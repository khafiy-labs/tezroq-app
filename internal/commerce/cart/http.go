package cart

import (
	"bytes"
	"context"
	"crypto/sha256"
	_ "embed"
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
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type result map[string]any
type created result

func (created) HTTPStatus() int { return 201 }

func problem(r *http.Request, status int, code string) api.Problem {
	return api.NewProblem(r, "cart", status, code)
}
func failure(r *http.Request, status int, err error) error {
	if transaction.Retryable(err) {
		return err
	}

	var db *pgconn.PgError
	switch {
	case err == nil && status < 400:
		return nil
	case err == nil:
	case errors.Is(err, pgx.ErrNoRows), errors.Is(err, store.ErrNotMember), errors.Is(err, access.ErrNotMember):
		status = 404
	case errors.Is(err, ErrForbidden):
		status = 403
	case errors.Is(err, payment.ErrMethod):
		return problem(r, 409, "PAYMENT_METHOD_UNAVAILABLE")
	case errors.Is(err, ErrConfig), errors.Is(err, ErrConflict), errors.Is(err, inventory.ErrConflict), errors.Is(err, inventory.ErrCapacity), errors.Is(err, inventory.ErrStock), errors.Is(err, pricing.ErrPriceChanged):
		status = 409
	case errors.Is(err, ErrScope), errors.Is(err, inventory.ErrInvalid), errors.Is(err, ErrDelivery), errors.As(err, &db) && strings.HasPrefix(db.Code, "22"):
		status = 422
	default:
		status = 500
	}
	return problem(r, status, "")
}

func Register(router chi.Router, h store.Handler) {
	registerBuyer(router, h)
	slots := api.NewLimiter(64)
	for _, route := range append(customerRoutes, "POST carts", "GET carts/{id}", "PUT carts/{id}/items/{line_id}", "POST checkout/preview", "POST checkout", "POST orders", "GET orders", "GET orders/{id}", "POST orders/{id}/transitions", "PATCH orders/{id}/address") {
		method, path, _ := strings.Cut(route, " ")
		router.MethodFunc(method, "/api/v1/stores/{store_id}/"+path, slots.Wrap("cart", "", func(w http.ResponseWriter, r *http.Request) {
			h.SellerStatus(w, r, method != "GET", 200, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
				ctx := r.Context()
				if s.StoreID != chi.URLParam(r, "store_id") {
					return nil, failure(r, 404, nil)
				}
				if err := store.Scope(ctx, tx, user, s.OrganizationID, s.StoreID); err != nil {
					return nil, failure(r, 0, err)
				}
				m, err := access.Load(ctx, tx, s.OrganizationID, s.StoreID, user)
				if err != nil {
					return nil, failure(r, 0, err)
				}
				svc := Service{Scope: Scope{OrganizationID: s.OrganizationID, StoreID: s.StoreID}, Book: pricing.Book{}}
				decode := func(v any) bool {
					d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
					d.DisallowUnknownFields()
					return d.Decode(v) == nil && d.Decode(new(any)) == io.EOF
				}
				id, key := chi.URLParam(r, "id"), r.Header.Get("Idempotency-Key")
				if strings.HasPrefix(path, "customers") || strings.HasPrefix(path, "deliveries") {
					out, err := svc.customerHTTP(r, tx, m, path, id, decode)
					return out, failure(r, 0, err)
				}
				switch route {
				case "GET orders", "GET orders/{id}":
					out, err := svc.readOrders(r, tx, m, id)
					return out, failure(r, 0, err)
				case "PATCH orders/{id}/address":
					var b struct {
						Expected        int64 `json:"expected_version"`
						Address, Reason string
					}
					if !decode(&b) {
						return nil, failure(r, 422, nil)
					}
					status, err := svc.EditAddress(ctx, tx, user, key, AddressEdit{id, b.Expected, b.Address, b.Reason})
					return result{"order_id": id}, failure(r, status, err)
				case "POST orders/{id}/transitions":
					var b struct {
						Expected                       int64 `json:"expected_version"`
						Status, Reason, Note, Assignee string
					}
					if !decode(&b) {
						return nil, failure(r, 422, nil)
					}
					facts, err := loadFacts(r, tx, id)
					if err != nil {
						return nil, failure(r, 0, err)
					}
					status, err := svc.TransitionOrder(ctx, tx, user, key, Transition{id, b.Status, b.Reason, b.Note, b.Assignee, b.Expected}, facts)
					return result{"order_id": id}, failure(r, status, err)
				}
				if !m.Allows(access.OrderCreate) {
					return nil, failure(r, 403, nil)
				}
				var b basket
				if method != "GET" && !decode(&b) {
					return nil, failure(r, 422, nil)
				}
				out, err := svc.basket(r, tx, user, route, b)
				return out, failure(r, 0, err)
			})
		}))
	}
}

type basket struct {
	Lines                       []ManualLine
	Shared                      bool
	CartID                      string `json:"cart_id"`
	Expected                    int64  `json:"expected_version"`
	Warehouse, Contact, Address string
	Delivery                    *Delivery
	Revision                    string `json:"pricing_revision"`
	Settings                    int64  `json:"settings_version"`
	Media                       []string
	// PaymentMethod is optional: staff can sell first and record any receipt.
	PaymentMethod string `json:"payment_method,omitempty"`
}

func (s Service) basket(r *http.Request, t pgx.Tx, user, route string, b basket) (any, error) {
	ctx := r.Context()
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	key := r.Header.Get("Idempotency-Key")
	sale := route == "POST checkout" || route == "POST orders"
	body, err := json.Marshal(b)
	if err != nil {
		return nil, err
	}
	hash := sha256.Sum256(append([]byte(route), body...))
	if sale {
		if strings.TrimSpace(key) == "" || len(key) > 128 {
			return nil, ErrScope
		}
		// Wait for this actor's first transaction before inspecting its committed result.
		if _, err = t.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))", strings.Join([]string{org, shop, user, "checkout", key}, "/")); err != nil {
			return nil, err
		}
		var id string
		var prior []byte
		err = t.QueryRow(ctx, "SELECT id,request_hash FROM tezroq.orders WHERE actor_id=$1 AND request_key=$2", user, key).Scan(&id, &prior)
		if err == nil {
			if !bytes.Equal(prior, hash[:]) {
				return nil, ErrConflict
			}
			return result{"order_id": id}, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	var version int64
	if err = t.QueryRow(ctx, `SELECT currency,delivery_rates,coalesce((SELECT max(version) FROM tezroq.settings_versions WHERE store_id=$1),0) FROM tezroq.stores WHERE id=$1`, shop).Scan(&s.Scope.Currency, &s.Rates, &version); err != nil {
		return nil, err
	}
	s.AdvanceBPS, s.AdvanceMinor, err = store.AdvancePolicy(ctx, t, org, shop, version)
	if err != nil {
		return nil, err
	}
	id := chi.URLParam(r, "id")
	if id == "" {
		id = b.CartID
	}
	items := b.Lines
	var rev int64
	if id != "" {
		if route == "POST carts" || route == "POST orders" {
			return nil, ErrScope
		}
		err = t.QueryRow(ctx, "SELECT lines,version FROM tezroq.carts WHERE id=$1 FOR UPDATE", id).Scan(&items, &rev)
		if err != nil {
			return nil, err
		}
		if r.Method == "GET" {
			return result{"cart_id": id, "version": rev, "lines": items}, nil
		}
		if b.Expected != rev {
			return nil, ErrConflict
		}
		if r.Method == "PUT" {
			if len(b.Lines) != 1 {
				return nil, ErrScope
			}
			line := b.Lines[0]
			line.ID = chi.URLParam(r, "line_id")
			i := 0
			for i < len(items) && items[i].ID != line.ID {
				i++
			}
			if i == len(items) {
				items = append(items, line)
			} else {
				items[i] = line
			}
		} else if len(b.Lines) > 0 {
			return nil, ErrScope
		}
	}
	if len(items) > 100 {
		return nil, ErrScope
	}
	if len(items) > 0 {
		ids := make([]string, len(items))
		for i, line := range items {
			ids[i] = line.Item.VariantID
		}
		if err = s.loadBook(ctx, t, ids); err != nil {
			return nil, err
		}
	}
	var draft Draft
	if len(items) > 0 || route != "POST carts" {
		draft, err = s.Manual(items)
		if err != nil {
			return nil, ErrScope
		}
	}
	if route == "POST carts" {
		if items == nil {
			items = []ManualLine{}
		}
		err = t.QueryRow(ctx, "INSERT INTO tezroq.carts(organization_id,store_id,owner_id,shared,lines) VALUES($1,$2,$3,$4,$5) RETURNING id", org, shop, user, b.Shared, items).Scan(&id)
		return created{"cart_id": id, "version": 1}, err
	}
	if r.Method == "PUT" {
		_, err = t.Exec(ctx, "UPDATE tezroq.carts SET lines=$2,version=version+1 WHERE id=$1", id, items)
		return result{"cart_id": id, "version": rev + 1}, err
	}
	if id != "" {
		draft.Source = "buyer"
	}
	req := CheckoutRequest{Draft: draft, Warehouse: b.Warehouse, Contact: b.Contact, Address: b.Address, Delivery: b.Delivery, PricingRevision: b.Revision, SettingsVersion: b.Settings, Media: b.Media, PaymentMethod: b.PaymentMethod, httpHash: &hash}
	if !sale {
		quote, err := s.QuoteCheckout(req, time.Now())
		if err != nil {
			return nil, ErrScope
		}
		return result{"settings_version": version, "pricing_revision": quote.Version, "currency": s.Scope.Currency, "delivery_minor": strconv.FormatInt(quote.Delivery, 10), "total_minor": strconv.FormatInt(quote.Total, 10)}, nil
	}
	order, err := s.Checkout(ctx, t, user, key, req)
	return created{"order_id": order}, err
}

// loadBook reads the current prices of published variants into s.Book and locks
// them. It returns pgx.ErrNoRows unless every variant is on sale.
func (s Service) loadBook(ctx context.Context, t pgx.Tx, ids []string) error {
	rows, err := t.Query(ctx, `SELECT v.id::text,p.unit,v.price_minor,v.extras FROM tezroq.variants v JOIN tezroq.products p
 ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id)
 WHERE v.organization_id=$1 AND v.store_id=$2 AND v.id=ANY($3::uuid[]) AND v.price_minor IS NOT NULL AND p.status='published' ORDER BY v.id FOR SHARE OF v,p`, s.Scope.OrganizationID, s.Scope.StoreID, ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var variant string
		rate := pricing.Rate{Currency: s.Scope.Currency}
		if err = rows.Scan(&variant, &rate.Unit, &rate.Minor, &rate.Extras); err != nil {
			return err
		}
		s.Book[variant] = rate
	}
	if rows.Err() != nil {
		return rows.Err()
	}
	for _, id := range ids {
		if _, ok := s.Book[id]; !ok {
			return pgx.ErrNoRows
		}
	}
	return nil
}

// Lock before aggregating so a concurrent refund cannot invalidate the decision.
func loadFacts(r *http.Request, t pgx.Tx, id string) (OrderFacts, error) {
	ctx := r.Context()
	var f OrderFacts
	err := t.QueryRow(ctx, `SELECT required_advance,CASE WHEN recipient_phone IS NULL THEN 'picked_up' ELSE 'delivered' END FROM tezroq.orders WHERE id=$1 FOR UPDATE`, id).Scan(&f.RequiredAdvance, &f.Fulfillment)
	if err != nil {
		return f, err
	}
	// Stock reservations are the only P0 resource. Completion records handover.
	f.SlotAvailable = true
	f.Paid, err = paidTotal(ctx, t, id)
	return f, err
}

// paidTotal returns the receipts of an order without its refunds.
func paidTotal(ctx context.Context, t pgx.Tx, id string) (int64, error) {
	var paid int64
	err := t.QueryRow(ctx, `SELECT coalesce(sum(p.amount_minor-coalesce((SELECT sum(CASE d.kind WHEN 'refund' THEN d.amount_minor WHEN 'reversal' THEN -d.amount_minor ELSE 0 END) FROM tezroq.disbursements d WHERE d.payment_id=p.id),0)),0)::bigint FROM tezroq.payments p WHERE p.order_id=$1`, id).Scan(&paid)
	return paid, err
}

//go:embed orders.sql
var orderListSQL string

func (s Service) readOrders(r *http.Request, t pgx.Tx, m access.Member, id string) (any, error) {
	if !m.Allows(access.OrderRead) {
		return nil, ErrForbidden
	}
	if id == "" {
		var cursor pgtype.UUID
		if raw := r.URL.Query().Get("cursor"); raw != "" && cursor.Scan(raw) != nil {
			return nil, ErrScope
		}
		args := []any{s.Scope.OrganizationID, s.Scope.StoreID}
		filter := ""
		switch m.Permissions[access.OrderRead] {
		case access.ScopeStore:
		case access.ScopeBranch:
			filter = " AND o.branch_id=ANY($3::uuid[])"
			args = append(args, m.BranchList())
		case access.ScopeAssigned:
			filter = " AND h.assignee=$3"
			args = append(args, m.UserID)
		default:
			return nil, ErrForbidden
		}
		data, err := page(r, t, orderListSQL+filter, "o.id", args...)
		if err != nil {
			return nil, err
		}
		out := data.(result)
		items := out["items"].([]map[string]any)
		for _, item := range items {
			item["order_id"] = item["id"]
			delete(item, "id")
		}
		return result{"orders": items, "next_cursor": out["next_cursor"]}, nil
	}
	ctx := r.Context()
	rows, err := t.Query(ctx, `SELECT o.id,o.branch_id,o.status,o.currency,o.total::text,h.version,coalesce(h.assignee::text,''),coalesce(h.address,''),o.delivery_minor::text,o.required_advance::text,o.contact,coalesce(o.recipient_name,''),coalesce(o.recipient_phone,''),coalesce(o.buyer_comment,'')
 FROM tezroq.orders o JOIN LATERAL (SELECT version,address,assignee FROM tezroq.order_history WHERE order_id=o.id ORDER BY version DESC LIMIT 1) h ON true
 WHERE o.branch_id IS NOT NULL AND o.id=$1 AND o.organization_id=$2 AND o.store_id=$3`, id, s.Scope.OrganizationID, s.Scope.StoreID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	if !rows.Next() {
		if rows.Err() != nil {
			return nil, rows.Err()
		}
		return nil, pgx.ErrNoRows
	}
	var order, branch, status, currency, total, assigned, address, delivery, advance, contact, recipient, phone, comment string
	var version int64
	if err = rows.Scan(&order, &branch, &status, &currency, &total, &version, &assigned, &address, &delivery, &advance, &contact, &recipient, &phone, &comment); err != nil {
		return nil, err
	}
	if !m.Can(access.OrderRead, access.Target{BranchID: branch, AssigneeID: assigned}) {
		return nil, pgx.ErrNoRows
	}
	item := result{"order_id": order, "status": status, "currency": currency, "total_minor": total, "version": version, "delivery_minor": delivery, "required_advance_minor": advance}
	if m.Allows(access.CustomerRead) {
		item["contact"], item["recipient_name"], item["recipient_phone"], item["comment"] = contact, recipient, phone, comment
	}

	rows.Close()
	paid, err := paidTotal(ctx, t, id)
	if err != nil {
		return nil, err
	}
	if item["payment"], err = payment.OrderSummary(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, id); err != nil {
		return nil, err
	}
	item["paid_minor"] = strconv.FormatInt(paid, 10)
	var lines json.RawMessage
	err = t.QueryRow(ctx, `SELECT coalesce(json_agg(json_build_object('name',name,'sku',sku,'quantity',quantity::text,'unit',unit,'unit_price',unit_price::text) ORDER BY line_no),'[]') FROM tezroq.order_items WHERE order_id=$1`, id).Scan(&lines)
	item["lines"] = lines
	item["address"] = address
	return item, err
}
