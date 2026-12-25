package inventory

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

func problem(r *http.Request, status int, code string) api.Problem {
	return api.NewProblem(r, "inventory", status, code)
}
func failure(r *http.Request, err error) error {
	if transaction.Retryable(err) {
		return err
	}

	var db *pgconn.PgError
	status := 500
	switch {
	case err == nil:
		return nil
	case errors.Is(err, ErrPending):
		return problem(r, 409, "REQUEST_IN_PROGRESS")
	case errors.Is(err, ErrStock):
		return problem(r, 409, "INSUFFICIENT_STOCK")
	case errors.Is(err, ErrConflict):
		status = 409
	case errors.Is(err, ErrDenied):
		status = 403
	case errors.As(err, &db) && db.Code == "23503", errors.Is(err, pgx.ErrNoRows), errors.Is(err, store.ErrNotMember), errors.Is(err, access.ErrNotMember):
		status = 404
	case errors.Is(err, ErrInvalid), errors.As(err, &db) && strings.HasPrefix(db.Code, "22"):
		status = 422
	}
	return problem(r, status, "")
}

const root = "/api/v1/stores/{store_id}/inventory"

func Register(router chi.Router, h store.Handler) {
	register(router, h, api.NewLimiter(64))
}

func register(router chi.Router, h store.Handler, slots api.Limiter) {
	for _, route := range []struct{ method, path string }{
		{"GET", ""}, {"GET", "/movements"}, {"GET", "/reservations"}, {"GET", "/stock-reviews"}, {"GET", "/warehouses"}, {"POST", "/movements"},
	} {
		path := route.path
		write := route.method == "POST"
		status := http.StatusOK
		if write {
			status = http.StatusCreated
		}
		router.MethodFunc(route.method, root+path, slots.Wrap("inventory", "", func(w http.ResponseWriter, r *http.Request) {
			h.SellerStatus(w, r, write, status, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
				if chi.URLParam(r, "store_id") != s.StoreID {
					return nil, failure(r, pgx.ErrNoRows)
				}
				if !write {
					out, err := list(r, tx, user, s, path)
					if err == nil {
						err = addPictures(out, func(media string) string {
							return h.Preview(r.Context(), s.OrganizationID, s.StoreID, media)
						})
					}
					return out, failure(r, err)
				}
				var b struct {
					Kind      string `json:"kind"`
					Warehouse string `json:"warehouse_id"`
					Variant   string `json:"variant_id"`
					Quantity  string `json:"quantity"`
				}
				d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
				d.DisallowUnknownFields()
				if d.Decode(&b) != nil || d.Decode(new(any)) != io.EOF || b.Warehouse == "" || b.Variant == "" || (b.Kind != "receipt" && b.Kind != "issue" && b.Kind != "count") {
					return nil, failure(r, ErrInvalid)
				}
				err := Apply(r.Context(), tx, user, s.OrganizationID, s.StoreID, r.Header.Get("Idempotency-Key"), Movement{Kind: b.Kind, Warehouse: b.Warehouse, Variant: b.Variant, Quantity: b.Quantity})
				return b, failure(r, err)
			})
		}))
	}
}

func list(r *http.Request, tx pgx.Tx, user string, s *login.Seller, path string) (any, error) {
	ctx, q := r.Context(), r.URL.Query()
	warehouse := q.Get("warehouse_id")
	limit := 25
	if q.Has("limit") {
		limit, _ = strconv.Atoi(q.Get("limit"))
	}
	if warehouse == "" && path != "/warehouses" || limit < 1 || limit > 100 {
		return nil, ErrInvalid
	}
	org, shop := s.OrganizationID, s.StoreID
	if err := store.Scope(ctx, tx, user, org, shop); err != nil {
		return nil, err
	}
	member, err := access.Load(ctx, tx, org, shop, user)
	if err != nil {
		return nil, err
	}
	if path == "/warehouses" {
		if !member.Can(access.InventoryRead, access.Target{}) {
			return nil, ErrDenied
		}
		var branches []string // Nil means every branch.
		if member.Permissions[access.InventoryRead] != access.ScopeStore {
			branches = member.BranchList()
		}
		return page(ctx, tx, `SELECT w.name||'/'||w.id AS k,w.id,w.name,b.name AS branch_name
 FROM tezroq.warehouses w JOIN tezroq.branches b ON (b.organization_id,b.store_id,b.id)=(w.organization_id,w.store_id,w.branch_id)
 WHERE w.organization_id=$1 AND w.store_id=$2 AND ($3::text[] IS NULL OR w.branch_id=ANY($3::text[]::uuid[]))`, org, shop, branches, q.Get("cursor"), limit)
	}
	var branch string
	if err = tx.QueryRow(ctx, "SELECT branch_id FROM tezroq.warehouses WHERE organization_id=$1 AND store_id=$2 AND id=$3", org, shop, warehouse).Scan(&branch); err != nil {
		return nil, err
	}
	if !member.Can(access.InventoryRead, access.Target{BranchID: branch}) {
		return nil, ErrDenied
	}
	// Each query produces one unique, immutable sort key per visible row.
	var query string
	var extra []any
	switch path {
	case "":
		query = `SELECT variant_id::text AS k,variant_id,on_hand::text,reserved::text,(on_hand-reserved)::text AS available FROM tezroq.stock_balances WHERE organization_id=$1 AND store_id=$2 AND warehouse_id=$3`
		if product := q.Get("product_id"); product != "" {
			query += ` AND variant_id IN (SELECT id FROM tezroq.variants WHERE organization_id=$1 AND store_id=$2 AND product_id=$6::text::uuid)`
			extra = append(extra, product)
		}
		if q.Get("all") == "true" {
			// A variant without a movement has no balance row, but it can get its first receipt.
			query = `SELECT lower(p.name)||'/'||p.id||'/'||v.sku||'/'||v.id AS k,v.id AS variant_id,p.id AS product_id,p.name AS product_name,p.unit,v.sku,v.combination,` + picture + `,
 coalesce(b.on_hand,0)::text AS on_hand,coalesce(b.reserved,0)::text AS reserved,(coalesce(b.on_hand,0)-coalesce(b.reserved,0))::text AS available
 FROM tezroq.variants v JOIN tezroq.products p ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id)
 LEFT JOIN tezroq.stock_balances b ON (b.organization_id,b.store_id,b.warehouse_id,b.variant_id)=(v.organization_id,v.store_id,$3,v.id)
 WHERE v.organization_id=$1 AND v.store_id=$2 AND (p.status<>'archived' OR b.on_hand>0)`
			if len(extra) > 0 {
				query += ` AND p.id=$6::text::uuid`
			}
			if text := strings.TrimSpace(q.Get("q")); text != "" {
				extra = append(extra, text)
				at := "lower($" + strconv.Itoa(5+len(extra)) + "::text)"
				query += ` AND (strpos(lower(p.name),` + at + `)>0 OR strpos(lower(v.sku),` + at + `)>0 OR lower(v.barcode)=` + at + `)`
			}
			switch q.Get("stock") {
			case "":
			case "low":
				query += ` AND coalesce(b.on_hand-b.reserved,0)<=1`
			case "out":
				query += ` AND coalesce(b.on_hand-b.reserved,0)<=0`
			default:
				return nil, ErrInvalid
			}
		}
	case "/movements":
		var at time.Time
		var id pgtype.UUID
		if raw := q.Get("cursor"); raw != "" {
			stamp, key, _ := strings.Cut(raw, "/")
			at, err = time.Parse(time.RFC3339Nano, stamp)
			if err != nil || id.Scan(key) != nil {
				return nil, ErrInvalid
			}
		} else {
			id.Valid = true
		}
		compare, direction := ">", "ASC"
		if q.Get("order") == "desc" {
			compare, direction = "<", "DESC"
			if q.Get("cursor") == "" {
				at = time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)
			}
		}
		rows, err := tx.Query(ctx, `SELECT created_at,id::text,json_build_object('id',id,'variant_id',variant_id,'kind',kind,'hand_delta',hand_delta::text,'reserved_delta',reserved_delta::text,'created_at',created_at)
 FROM tezroq.stock_movements WHERE organization_id=$1 AND store_id=$2 AND warehouse_id=$3
 AND ($7='' OR variant_id=nullif($7,'')::uuid) AND (created_at,id)`+compare+`($4,$5) ORDER BY created_at `+direction+`,id `+direction+` LIMIT $6`, org, shop, warehouse, at, id, limit+1, q.Get("variant_id"))
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		items := []json.RawMessage{}
		var last, next string
		for rows.Next() {
			if len(items) == limit {
				next = last
				break
			}
			var item json.RawMessage
			var key string
			if err = rows.Scan(&at, &key, &item); err != nil {
				return nil, err
			}
			items = append(items, item)
			last = at.UTC().Format(time.RFC3339Nano) + "/" + key
		}
		return map[string]any{"items": items, "next_cursor": next}, rows.Err()
	case "/reservations":
		// The key counts down, so that the newest reservation comes first.
		query = `SELECT to_char(9e15-extract(epoch FROM m.created_at)*1e6,'FM0000000000000000')||'/'||m.id AS k,
 r.id,m.variant_id,m.reserved_delta::text AS quantity,r.status,r.expires_at,m.created_at,
 p.id AS product_id,p.name AS product_name,p.unit,v.sku,v.combination,o.id AS order_id,o.status AS order_status,` + picture + `
 FROM tezroq.stock_movements m JOIN tezroq.reservation_items i ON (i.organization_id,i.store_id,i.movement_id)=(m.organization_id,m.store_id,m.id)
 JOIN tezroq.reservations r ON (r.organization_id,r.store_id,r.id)=(i.organization_id,i.store_id,i.reservation_id)
 JOIN tezroq.variants v ON (v.organization_id,v.store_id,v.id)=(m.organization_id,m.store_id,m.variant_id)
 JOIN tezroq.products p ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id)
 LEFT JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.reservation_id)=(r.organization_id,r.store_id,r.id)
 WHERE m.organization_id=$1 AND m.store_id=$2 AND m.warehouse_id=$3`
		if status := q.Get("status"); status != "" {
			query += ` AND r.status=$6`
			extra = append(extra, status)
		}
	case "/stock-reviews":
		warehouse = branch
		query = `SELECT stock_review_at::text||'/'||id AS k,id AS order_id,stock_review_at FROM tezroq.orders WHERE organization_id=$1 AND store_id=$2 AND branch_id=$3 AND stock_review_at IS NOT NULL`
	}
	out, err := page(ctx, tx, query, org, shop, warehouse, q.Get("cursor"), limit, extra...)
	if err != nil {
		return nil, err
	}
	return out, addNumbers(ctx, tx, org, shop, out.(map[string]any)["items"].([]json.RawMessage))
}

// addNumbers adds the order number to each row that names an order.
func addNumbers(ctx context.Context, tx pgx.Tx, org, shop string, items []json.RawMessage) error {
	rows := make([]map[string]any, len(items))
	ids := []string{}
	for i, raw := range items {
		if err := json.Unmarshal(raw, &rows[i]); err != nil {
			return err
		}
		if id, ok := rows[i]["order_id"].(string); ok {
			ids = append(ids, id)
		}
	}
	numbers, err := orders.Numbers(ctx, tx, org, shop, ids)
	if err != nil {
		return err
	}
	for i, row := range rows {
		id, ok := row["order_id"].(string)
		if !ok {
			continue
		}
		row["order_number"] = numbers[id]
		if items[i], err = json.Marshal(row); err != nil {
			return err
		}
	}
	return nil
}

// picture selects the first picture of product p. addPictures signs it.
const picture = `(SELECT x.media_id FROM tezroq.product_media x WHERE (x.organization_id,x.store_id,x.product_id)=(p.organization_id,p.store_id,p.id) ORDER BY x.id LIMIT 1) AS media_id`

// addPictures replaces the media ID of each row with an address for the browser.
func addPictures(out any, sign func(media string) string) error {
	page, _ := out.(map[string]any)
	items, _ := page["items"].([]json.RawMessage)
	for i, raw := range items {
		var row map[string]any
		if err := json.Unmarshal(raw, &row); err != nil {
			return err
		}
		media, ok := row["media_id"]
		if !ok {
			continue
		}
		id, _ := media.(string)
		row["image_url"] = sign(id)
		delete(row, "media_id")
		next, err := json.Marshal(row)
		if err != nil {
			return err
		}
		items[i] = next
	}
	return nil
}

// page runs a query whose unique column k orders the rows and is the cursor.
// The query filters by organization $1, store $2 and filter $3. The extra
// arguments start at $6.
func page(ctx context.Context, tx pgx.Tx, query, org, shop string, filter any, cursor string, limit int, extra ...any) (any, error) {
	args := append([]any{org, shop, filter, cursor, limit + 1}, extra...)
	rows, err := tx.Query(ctx, "SELECT k,to_jsonb(x)-'k' FROM ("+query+") x WHERE k>$4 ORDER BY k LIMIT $5", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []json.RawMessage{}
	last, next := "", ""
	for rows.Next() {
		if len(items) == limit {
			next = last
			break
		}
		var item json.RawMessage
		if err = rows.Scan(&last, &item); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return map[string]any{"items": items, "next_cursor": next}, rows.Err()
}
