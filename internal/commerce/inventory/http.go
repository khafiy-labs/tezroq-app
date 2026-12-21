package inventory

import (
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
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type problem struct {
	status  int
	request string
	code    string
}

func (p problem) Error() string { return http.StatusText(p.status) }
func (p problem) WriteError(w http.ResponseWriter) {
	code := strings.ReplaceAll(strings.ToUpper(p.Error()), " ", "_")
	if p.code != "" {
		code = p.code
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(p.status)
	json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": code, "message_key": "inventory." + strings.ToLower(code), "request_id": p.request, "fields": []any{}}})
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
		return problem{409, middleware.GetReqID(r.Context()), "REQUEST_IN_PROGRESS"}
	case errors.Is(err, ErrStock):
		return problem{409, middleware.GetReqID(r.Context()), "INSUFFICIENT_STOCK"}
	case errors.Is(err, ErrConflict):
		status = 409
	case errors.Is(err, ErrDenied):
		status = 403
	case errors.As(err, &db) && db.Code == "23503", errors.Is(err, pgx.ErrNoRows), errors.Is(err, store.ErrNotMember), errors.Is(err, access.ErrNotMember):
		status = 404
	case errors.Is(err, ErrInvalid), errors.As(err, &db) && strings.HasPrefix(db.Code, "22"):
		status = 422
	}
	return problem{status, middleware.GetReqID(r.Context()), ""}
}

const root = "/api/v1/stores/{store_id}/inventory"

func Register(router chi.Router, h store.Handler) {
	register(router, h, make(chan struct{}, 64))
}

func register(router chi.Router, h store.Handler, slots chan struct{}) {
	for _, route := range []struct{ method, path string }{
		{"GET", ""}, {"GET", "/movements"}, {"GET", "/reservations"}, {"GET", "/stock-reviews"}, {"POST", "/movements"},
	} {
		path := route.path
		write := route.method == "POST"
		status := http.StatusOK
		if write {
			status = http.StatusCreated
		}
		router.MethodFunc(route.method, root+path, func(w http.ResponseWriter, r *http.Request) {
			select {
			case slots <- struct{}{}:
				defer func() { <-slots }()
			default:
				problem{429, middleware.GetReqID(r.Context()), ""}.WriteError(w)
				return
			}
			h.SellerStatus(w, r, write, status, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
				if chi.URLParam(r, "store_id") != s.StoreID {
					return nil, failure(r, pgx.ErrNoRows)
				}
				if !write {
					out, err := list(r, tx, user, s, path)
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
		})
	}
}

func list(r *http.Request, tx pgx.Tx, user string, s *login.Seller, path string) (any, error) {
	ctx, q := r.Context(), r.URL.Query()
	warehouse := q.Get("warehouse_id")
	limit := 25
	if q.Has("limit") {
		limit, _ = strconv.Atoi(q.Get("limit"))
	}
	if warehouse == "" || limit < 1 || limit > 100 {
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
	var branch string
	if err = tx.QueryRow(ctx, "SELECT branch_id FROM tezroq.warehouses WHERE organization_id=$1 AND store_id=$2 AND id=$3", org, shop, warehouse).Scan(&branch); err != nil {
		return nil, err
	}
	if !member.Can(access.InventoryRead, access.Target{BranchID: branch}) {
		return nil, ErrDenied
	}
	// Each query produces one unique, immutable sort key per visible row.
	var query string
	switch path {
	case "":
		query = `SELECT variant_id::text AS k,variant_id,on_hand::text,reserved::text,(on_hand-reserved)::text AS available FROM tezroq.stock_balances WHERE organization_id=$1 AND store_id=$2 AND warehouse_id=$3`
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
		rows, err := tx.Query(ctx, `SELECT created_at,id::text,json_build_object('id',id,'variant_id',variant_id,'kind',kind,'hand_delta',hand_delta::text,'reserved_delta',reserved_delta::text,'created_at',created_at)
 FROM tezroq.stock_movements WHERE organization_id=$1 AND store_id=$2 AND warehouse_id=$3
 AND (created_at,id)>($4,$5) ORDER BY created_at,id LIMIT $6`, org, shop, warehouse, at, id, limit+1)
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
		query = `SELECT m.id::text AS k,r.id,m.variant_id,m.reserved_delta::text AS quantity,r.status,r.expires_at
 FROM tezroq.stock_movements m JOIN tezroq.reservation_items i ON (i.organization_id,i.store_id,i.movement_id)=(m.organization_id,m.store_id,m.id)
 JOIN tezroq.reservations r ON (r.organization_id,r.store_id,r.id)=(i.organization_id,i.store_id,i.reservation_id)
 WHERE m.organization_id=$1 AND m.store_id=$2 AND m.warehouse_id=$3`
	case "/stock-reviews":
		warehouse = branch
		query = `SELECT stock_review_at::text||'/'||id AS k,id AS order_id,stock_review_at FROM tezroq.orders WHERE organization_id=$1 AND store_id=$2 AND branch_id=$3 AND stock_review_at IS NOT NULL`
	}
	rows, err := tx.Query(ctx, "SELECT k,to_jsonb(x)-'k' FROM ("+query+") x WHERE k>$4 ORDER BY k LIMIT $5", org, shop, warehouse, q.Get("cursor"), limit+1)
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
