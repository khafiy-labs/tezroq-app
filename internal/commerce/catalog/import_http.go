package catalog

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type importState struct {
	Variant      string  `json:"variant"`
	Version      string  `json:"version"`
	Unit         string  `json:"unit"`
	Status       string  `json:"status"`
	CurrentPrice *string `json:"current_price_minor"`
	CurrentStock string  `json:"current_stock"`
	Reserved     string  `json:"reserved"`
}
type importPreview struct {
	Rows    []importRow   `json:"rows"`
	Issues  []importIssue `json:"issues"`
	Current []importState `json:"current"`
	Token   string        `json:"token,omitempty"`
	// Plan is the first limit that refuses this import now.
	Plan *plan.Refusal `json:"plan,omitempty"`
}

func importRoute(router chi.Router, h store.Handler) {
	// An update of prices and stock does not wait for the imports of new products.
	creates, updates := api.NewLimiter(2), api.NewLimiter(2)
	for _, action := range []string{"preview", "commit"} {
		serve := func(w http.ResponseWriter, r *http.Request) {
			// Do not hold a database connection while a slow client uploads.
			if r.Header.Get("Origin") != h.Origin || h.Origin == "" {
				(&api.Error{Status: 403, Code: "INVALID_ORIGIN"}).WriteError(w)
				return
			}
			if c, err := r.Cookie("__Host-session"); err != nil || c.Value == "" {
				(&api.Error{Status: 401, Code: "UNAUTHORIZED"}).WriteError(w)
				return
			}
			body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, importFileLimit))
			if err != nil {
				(&api.Error{Status: 422, Code: "IMPORT_FILE"}).WriteError(w)
				return
			}
			h.SellerStatus(w, r, true, 200, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
				ctx := r.Context()
				if s.StoreID != chi.URLParam(r, "store_id") {
					return nil, failure(r, nil, pgx.ErrNoRows)
				}
				if err := store.Scope(ctx, tx, user, s.OrganizationID, s.StoreID); err != nil {
					return nil, failure(r, nil, err)
				}
				member, err := access.Load(ctx, tx, s.OrganizationID, s.StoreID, user)
				if err != nil {
					return nil, failure(r, nil, err)
				}
				a := Writer{tx, s.OrganizationID, s.StoreID, user, member}
				if !member.Allows(access.CatalogWrite) {
					return nil, failure(r, nil, forbidden)
				}
				q := r.URL.Query()
				mode, format, category, warehouse := q.Get("mode"), q.Get("format"), q.Get("category"), q.Get("warehouse")
				result, err := a.previewImport(ctx, member, body, format, mode, category, warehouse, action == "commit")
				if err != nil {
					return nil, importFailure(r, err)
				}
				if action == "preview" {
					if mode == "create" && result.Token != "" {
						if result.Plan, err = a.importLimit(ctx, result.Rows); err != nil {
							return nil, importFailure(r, err)
						}
					}
					return result, nil
				}
				if result.Token == "" || q.Get("token") != result.Token {
					return nil, &api.Error{Status: 409, Code: "IMPORT_CHANGED"}
				}
				if err := a.applyImport(ctx, result, mode, category, warehouse); err != nil {
					return nil, importFailure(r, err)
				}
				return map[string]any{"rows": len(result.Rows), "mode": mode}, nil
			})
		}
		router.Post("/api/v1/stores/{store_id}/catalog-import/"+action, func(w http.ResponseWriter, r *http.Request) {
			limiter := creates
			if r.URL.Query().Get("mode") == "update" {
				limiter = updates
			}
			limiter.Wrap("catalog", "RATE_LIMITED", serve)(w, r)
		})
	}
}

func importFailure(r *http.Request, err error) error {
	if errors.Is(err, inventory.ErrDenied) {
		return failure(r, nil, forbidden)
	}
	if errors.Is(err, inventory.ErrInvalid) {
		return failure(r, nil, invalid)
	}
	if errors.Is(err, inventory.ErrStock) || errors.Is(err, inventory.ErrConflict) || errors.Is(err, inventory.ErrPending) {
		return failure(r, nil, conflict)
	}
	return failure(r, nil, err)
}

func (a Writer) previewImport(ctx context.Context, m access.Member, data []byte, format, mode, category, warehouse string, commit bool) (importPreview, error) {
	rows, issues := parseImport(data, format, mode)
	p := importPreview{Rows: rows, Issues: issues, Current: make([]importState, len(rows))}
	if p.Rows == nil {
		p.Rows = []importRow{}
	}
	if len(issues) > 0 {
		return p, nil
	}
	if mode == "create" {
		var actual string
		if err := a.tx.QueryRow(ctx, "SELECT id::text FROM tezroq.categories WHERE id::text=$1 AND organization_id=$2 AND store_id=$3", category, a.org, a.shop).Scan(&actual); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				p.Issues = append(p.Issues, issue(0, "CATEGORY"))
				return p, nil
			}
			return p, err
		}
	}
	needStock := false
	for _, r := range rows {
		if r.Stock != nil {
			needStock = true
			break
		}
	}
	if needStock {
		var branch string
		err := a.tx.QueryRow(ctx, "SELECT branch_id::text FROM tezroq.warehouses WHERE id::text=$1 AND organization_id=$2 AND store_id=$3", warehouse, a.org, a.shop).Scan(&branch)
		if errors.Is(err, pgx.ErrNoRows) {
			p.Issues = append(p.Issues, issue(0, "WAREHOUSE"))
			return p, nil
		}
		if err != nil {
			return p, err
		}
		if !m.Can(access.InventoryAdjust, access.Target{BranchID: branch}) {
			p.Issues = append(p.Issues, issue(0, "STOCK_PERMISSION"))
			return p, nil
		}
	}
	for i, row := range rows {
		var state importState
		query := `SELECT v.id::text,v.xmin::text,p.unit,p.status,v.price_minor::text
 FROM tezroq.variants v JOIN tezroq.products p USING(organization_id,store_id)
 WHERE p.id=v.product_id AND v.organization_id=$1 AND v.store_id=$2 AND v.sku=$3`
		if commit {
			query += " FOR UPDATE OF v,p"
		}
		err := a.tx.QueryRow(ctx, query, a.org, a.shop, row.SKU).Scan(&state.Variant, &state.Version, &state.Unit, &state.Status, &state.CurrentPrice)
		if errors.Is(err, pgx.ErrNoRows) {
			if mode == "update" {
				p.Issues = append(p.Issues, issue(row.Line, "SKU_MISSING"))
				continue
			}
			used, err := dbsql.New(a.tx).IsSKUUsed(ctx, dbsql.IsSKUUsedParams{OrganizationID: a.org, StoreID: a.shop, Sku: row.SKU})
			if err != nil {
				return p, err
			}
			if used {
				p.Issues = append(p.Issues, issue(row.Line, "SKU_RETIRED"))
			}
			continue
		}
		if err != nil {
			return p, err
		}
		if mode == "create" {
			p.Issues = append(p.Issues, issue(row.Line, "SKU_EXISTS"))
			continue
		}
		if state.Status == "archived" {
			p.Issues = append(p.Issues, issue(row.Line, "ARCHIVED"))
		}
		if row.Stock != nil {
			if (state.Unit == "dona" || state.Unit == "piece" || state.Unit == "pcs") && !wholeQuantity(*row.Stock) {
				p.Issues = append(p.Issues, issue(row.Line, "STOCK"))
			}
			state.CurrentStock, state.Reserved, err = inventory.CountSnapshot(ctx, a.tx, a.actor, a.org, a.shop, warehouse, state.Variant, commit)
			if err != nil {
				return p, err
			}
			target, _ := new(big.Rat).SetString(*row.Stock)
			reserved, _ := new(big.Rat).SetString(state.Reserved)
			if target == nil || reserved == nil || target.Cmp(reserved) < 0 {
				p.Issues = append(p.Issues, issue(row.Line, "RESERVED"))
			}
		}
		p.Current[i] = state
	}
	if len(p.Issues) > 0 {
		return p, nil
	}
	// Bind the confirmation to the exact input, tenant, actor and observed versions.
	fileHash := sha256.Sum256(data)
	raw, err := json.Marshal([]any{a.org, a.shop, a.actor, mode, format, category, warehouse, hex.EncodeToString(fileHash[:]), p.Current})
	if err != nil {
		return p, err
	}
	hash := sha256.Sum256(raw)
	p.Token = hex.EncodeToString(hash[:])
	return p, nil
}
func (a Writer) applyImport(ctx context.Context, p importPreview, mode, category, warehouse string) error {
	if mode == "update" {
		for i, row := range p.Rows {
			v := p.Current[i].Variant
			if row.Price != nil {
				_, err := a.tx.Exec(ctx, "UPDATE tezroq.variants SET price_minor=$1 WHERE organization_id=$2 AND store_id=$3 AND id=$4", row.Price, a.org, a.shop, v)
				if err == nil {
					err = a.priced(ctx, nil, &v)
				}
				if err != nil {
					return err
				}
			}
			if row.Stock != nil {
				if err := inventory.Apply(ctx, a.tx, a.actor, a.org, a.shop, fmt.Sprintf("import/%s/%d", p.Token, row.Line), inventory.Movement{Kind: "count", Warehouse: warehouse, Variant: v, Quantity: *row.Stock}); err != nil {
					return err
				}
			}
		}
		return nil
	}
	// These locks come before the lock of the store in Create. Nothing else takes both.
	for _, action := range []plan.Action{plan.ImportJob, plan.ImportRows} {
		if err := a.permit(ctx, action, len(p.Rows), ""); err != nil {
			return err
		}
	}
	groups := map[string][]importRow{}
	var keys []string
	for _, row := range p.Rows {
		if len(groups[row.Group]) == 0 {
			keys = append(keys, row.Group)
		}
		groups[row.Group] = append(groups[row.Group], row)
	}
	for _, key := range keys {
		batch := groups[key]
		product := Product{Category: category, Name: batch[0].Name, Unit: batch[0].Unit}
		for _, row := range batch {
			product.Variants = append(product.Variants, Variant{SKU: row.SKU, Barcode: row.Barcode, Options: row.Options})
		}
		id, err := a.Create(ctx, product)
		if err != nil {
			return err
		}
		for _, row := range batch {
			var v string
			err = a.tx.QueryRow(ctx, "UPDATE tezroq.variants SET price_minor=$1 WHERE organization_id=$2 AND store_id=$3 AND product_id=$4 AND sku=$5 RETURNING id::text", row.Price, a.org, a.shop, id, row.SKU).Scan(&v)
			if err != nil {
				return err
			}
			if row.Stock != nil && strings.Trim(*row.Stock, "0.") != "" {
				if err := inventory.Apply(ctx, a.tx, a.actor, a.org, a.shop, fmt.Sprintf("import/%s/%d", p.Token, row.Line), inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: v, Quantity: *row.Stock}); err != nil {
					return err
				}
			}
		}
	}
	return plan.CountImport(ctx, a.tx, len(p.Rows))
}

// importLimit finds the first limit that refuses the new rows.
func (a Writer) importLimit(ctx context.Context, rows []importRow) (*plan.Refusal, error) {
	products := map[string]bool{}
	for _, row := range rows {
		products[row.Group] = true
	}
	for _, check := range []plan.Check{
		{Action: plan.ImportJob, Units: int64(len(rows))}, {Action: plan.ImportRows, Units: int64(len(rows))},
		{Action: plan.AddProduct, Units: int64(len(products))}, {Action: plan.AddSKU, Units: int64(len(rows))},
	} {
		if refused, err := plan.Preview(ctx, a.tx, a.org, a.shop, check); refused != nil || err != nil {
			return refused, err
		}
	}
	return nil, nil
}
