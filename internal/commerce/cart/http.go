package cart

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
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
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/location"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
	"github.com/khafiy-labs/tezroq-app/internal/modules/quote"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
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
	var full *plan.Refusal
	switch {
	case errors.As(err, &full):
		p := full.Problem()
		p.Request = middleware.GetReqID(r.Context())
		return p
	case errors.Is(err, plan.ErrSuspended):
		return problem(r, 403, "STORE_SUSPENDED")
	case errors.Is(err, plan.ErrDenied):
		status = 403
	case err == nil && status < 400:
		return nil
	case err == nil:
	case errors.Is(err, pgx.ErrNoRows), errors.Is(err, store.ErrNotMember), errors.Is(err, access.ErrNotMember):
		status = 404
	case errors.Is(err, ErrForbidden):
		status = 403
	case errors.Is(err, store.ErrClosed):
		return problem(r, 409, "STORE_CLOSED")
	case errors.Is(err, errPaymentOption):
		return problem(r, 409, "PAYMENT_METHOD_UNAVAILABLE")
	case errors.Is(err, errFulfillmentOption):
		return problem(r, 409, "FULFILLMENT_UNAVAILABLE")
	case errors.Is(err, quote.ErrReadyDate):
		return problem(r, 409, "AGREED_DATE_PASSED")
	case errors.Is(err, quote.ErrProductionNotReady):
		return problem(r, 409, "PRODUCTION_NOT_READY")
	case errors.Is(err, errOfferChanged):
		return problem(r, 409, "SALES_TERMS_CHANGED")
	case errors.Is(err, ErrConfig), errors.Is(err, ErrConflict), errors.Is(err, inventory.ErrConflict), errors.Is(err, inventory.ErrCapacity), errors.Is(err, inventory.ErrStock), errors.Is(err, pricing.ErrPriceChanged):
		status = 409
	case errors.Is(err, customer.ErrPhone):
		p := problem(r, 422, "")
		p.Fields = []any{result{"path": "delivery.phone"}}
		return p
	case errors.Is(err, ErrScope), errors.Is(err, inventory.ErrInvalid), errors.Is(err, ErrDelivery), errors.As(err, &db) && strings.HasPrefix(db.Code, "22"):
		status = 422
	default:
		status = 500
	}
	return problem(r, status, "")
}

// StatusHook runs in the transaction that gave the order a new status.
type StatusHook func(ctx context.Context, tx pgx.Tx, org, shop, user, order, status string) error

func Register(router chi.Router, h store.Handler, changed ...StatusHook) {
	registerBuyer(router, h)
	slots := api.NewLimiter(64)
	router.Post("/api/v1/stores/{store_id}/orders/{id}/payments/completion", slots.Wrap("cart", "", func(w http.ResponseWriter, r *http.Request) {
		Service{Changed: changed}.settle(w, r, h)
	}))
	for _, route := range append(customerRoutes, "POST carts", "GET carts/{id}", "PUT carts/{id}/items/{line_id}", "POST checkout/preview", "POST checkout", "POST orders", "GET orders", "GET orders/{id}", "POST orders/{id}/transitions", "PATCH orders/{id}/address", "PATCH orders/{id}/deadline", "PATCH orders/{id}/pickup-time", "POST orders/{id}/returns", "POST orders/{id}/returns/{return_id}/receive", "POST deliveries/{id}/actions") {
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
				svc := Service{Scope: Scope{OrganizationID: s.OrganizationID, StoreID: s.StoreID}, Book: pricing.Book{}, Changed: changed}
				decode := func(v any) bool {
					d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
					d.DisallowUnknownFields()
					return d.Decode(v) == nil && d.Decode(new(any)) == io.EOF
				}
				id, key := chi.URLParam(r, "id"), r.Header.Get("Idempotency-Key")
				if route == "POST deliveries/{id}/actions" {
					var b CourierAction
					if !decode(&b) {
						return nil, failure(r, 422, nil)
					}
					status, err := svc.CourierAction(ctx, tx, user, key, id, b)
					return result{"order_id": id}, failure(r, status, err)
				}
				if strings.HasPrefix(path, "customers") || strings.HasPrefix(path, "deliveries") {
					out, err := svc.customerHTTP(r, tx, m, path, id, decode)
					return out, failure(r, 0, err)
				}
				switch route {
				case "GET orders", "GET orders/{id}":
					out, err := svc.readOrders(r, tx, m, id)
					if item, ok := out.(result); ok && err == nil {
						signLines(item, func(media string) string { return h.Preview(ctx, s.OrganizationID, s.StoreID, media) })
					}
					return out, failure(r, 0, err)
				case "POST orders/{id}/returns":
					var b ReturnApproval
					if !decode(&b) {
						return nil, failure(r, 422, nil)
					}
					out, status, err := svc.ApproveReturn(ctx, tx, user, key, id, b)
					return out, failure(r, status, err)
				case "POST orders/{id}/returns/{return_id}/receive":
					var b ReturnReceipt
					if !decode(&b) {
						return nil, failure(r, 422, nil)
					}
					status, err := svc.ReceiveReturn(ctx, tx, user, key, id, chi.URLParam(r, "return_id"), b)
					return result{"order_id": id}, failure(r, status, err)
				case "PATCH orders/{id}/pickup-time":
					var b PickupTimeEdit
					if !decode(&b) {
						return nil, failure(r, 422, nil)
					}
					b.OrderID = id
					status, err := svc.EditPickupTime(ctx, tx, user, key, b)
					return result{"order_id": id}, failure(r, status, err)
				case "PATCH orders/{id}/deadline":
					var b DeadlineEdit
					if !decode(&b) {
						return nil, failure(r, 422, nil)
					}
					b.OrderID = id
					status, err := svc.ExtendDeadline(ctx, tx, user, key, b)
					return result{"order_id": id}, failure(r, status, err)
				case "PATCH orders/{id}/address":
					var b struct {
						Expected        int64 `json:"expected_version"`
						Address, Reason string
						Location        *location.Input
					}
					if !decode(&b) {
						return nil, failure(r, 422, nil)
					}
					status, err := svc.EditAddress(ctx, tx, user, key, AddressEdit{id, b.Expected, b.Address, b.Reason, b.Location})
					return result{"order_id": id}, failure(r, status, err)
				case "POST orders/{id}/transitions":
					var b struct {
						Expected                       int64 `json:"expected_version"`
						Status, Reason, Note, Assignee string
					}
					if !decode(&b) {
						return nil, failure(r, 422, nil)
					}
					facts, err := svc.loadFacts(ctx, tx, id)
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
	// The options are optional: staff can sell first and record any receipt.
	PaymentOption     string `json:"payment_option_id,omitempty"`
	FulfillmentOption string `json:"fulfillment_option_id,omitempty"`
}

func (s Service) basket(r *http.Request, t pgx.Tx, user, route string, b basket) (any, error) {
	ctx := r.Context()
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	key := r.Header.Get("Idempotency-Key")
	q := dbsql.New(t)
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
		if err = q.LockKey(ctx, strings.Join([]string{org, shop, user, "checkout", key}, "/")); err != nil {
			return nil, err
		}
		prior, err := q.FindOrderByKey(ctx, dbsql.FindOrderByKeyParams{OrganizationID: org, StoreID: shop, ActorID: user, RequestKey: key})
		if err == nil {
			if !bytes.Equal(prior.RequestHash, hash[:]) {
				return nil, ErrConflict
			}
			return result{"order_id": prior.ID}, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	settings, err := q.GetCheckoutStore(ctx, dbsql.GetCheckoutStoreParams{OrganizationID: org, ID: shop})
	if err == nil {
		s.Rates = decodeDeliveryRates(settings.DeliveryRates)
	}
	if err != nil {
		return nil, err
	}
	s.Scope.Currency = settings.Currency
	version := settings.SettingsVersion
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
		saved, err := q.LockCart(ctx, dbsql.LockCartParams{OrganizationID: org, StoreID: shop, ID: id})
		if err == nil {
			items, rev = nil, saved.Version
			err = json.Unmarshal(saved.Lines, &items)
		}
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
	if items == nil {
		items = []ManualLine{}
	}
	lines, err := json.Marshal(items)
	if err != nil {
		return nil, err
	}
	if route == "POST carts" {
		id, err = q.CreateCart(ctx, dbsql.CreateCartParams{OrganizationID: org, StoreID: shop, OwnerID: user, Shared: b.Shared, Lines: lines})
		return created{"cart_id": id, "version": 1}, err
	}
	if r.Method == "PUT" {
		err = q.UpdateCart(ctx, dbsql.UpdateCartParams{Lines: lines, OrganizationID: org, StoreID: shop, ID: id})
		return result{"cart_id": id, "version": rev + 1}, err
	}
	if id != "" {
		draft.Source = "buyer"
	}
	req := CheckoutRequest{Draft: draft, Warehouse: b.Warehouse, Contact: b.Contact, Address: b.Address, Delivery: b.Delivery, PricingRevision: b.Revision, SettingsVersion: b.Settings, Media: b.Media, PaymentOption: b.PaymentOption, FulfillmentOption: b.FulfillmentOption, httpHash: &hash}
	if !sale {
		quote, err := s.QuoteCheckout(req, time.Now())
		if errors.Is(err, customer.ErrPhone) {
			return nil, err
		}
		if err != nil {
			return nil, ErrScope
		}
		current, err := loadOffer(ctx, t, s.Scope, settings)
		if err != nil {
			return nil, err
		}
		payments := current.payments(req.way(), quote)
		return result{"settings_version": version, "pricing_revision": current.revision(req.way(), quote, payments), "currency": s.Scope.Currency,
			"delivery_minor": strconv.FormatInt(quote.Delivery, 10), "total_minor": strconv.FormatInt(quote.Total, 10),
			"payment_options": payments, "fulfillment_options": current.fulfillments()}, nil
	}
	order, err := s.Checkout(ctx, t, user, key, req)
	return created{"order_id": order}, err
}

// loadBook reads the current prices of published variants into s.Book and locks
// them. It returns pgx.ErrNoRows unless every variant is on sale.
func (s Service) loadBook(ctx context.Context, t pgx.Tx, ids []string) error {
	rows, err := dbsql.New(t).LockPrices(ctx, dbsql.LockPricesParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID, IDs: ids})
	if err != nil {
		return err
	}
	for _, row := range rows {
		rate := pricing.Rate{Unit: row.Unit, Currency: s.Scope.Currency, Minor: row.PriceMinor}
		if err = json.Unmarshal(row.Extras, &rate.Extras); err != nil {
			return err
		}
		s.Book[row.ID] = rate
	}
	for _, id := range ids {
		if _, ok := s.Book[id]; !ok {
			return pgx.ErrNoRows
		}
	}
	return nil
}

// Lock before aggregating so a concurrent refund cannot invalidate the decision.
func (s Service) loadFacts(ctx context.Context, t pgx.Tx, id string) (OrderFacts, error) {
	q := dbsql.New(t)
	order, err := q.LockOrderFacts(ctx, dbsql.LockOrderFactsParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID, ID: id})
	if err != nil {
		return OrderFacts{}, err
	}
	state, err := s.orderProgress(ctx, t, []string{id}, nil)
	if err != nil {
		return OrderFacts{}, err
	}
	f := OrderFacts{RequiredAdvance: order.RequiredAdvance, Fulfillment: "picked_up", Quick: state[id].readyStock}
	if order.Delivery {
		f.Fulfillment = "delivered"
	}
	// Stock reservations are the only P0 resource. Completion records handover.
	f.SlotAvailable = true
	f.Paid, err = q.GetPaidTotal(ctx, id)
	return f, err
}

func (s Service) readOrders(r *http.Request, t pgx.Tx, m access.Member, id string) (any, error) {
	if !m.Allows(access.OrderRead) {
		return nil, ErrForbidden
	}
	if id == "" {
		return s.orderList(r, t, m)
	}
	ctx := r.Context()
	q := dbsql.New(t)
	o, err := q.GetOrder(ctx, dbsql.GetOrderParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID, ID: id})
	if err != nil {
		return nil, err
	}
	if !m.Can(access.OrderRead, access.Target{BranchID: o.BranchID, AssigneeID: o.Assignee}) {
		return nil, pgx.ErrNoRows
	}
	item := result{"order_id": o.ID, "order_number": o.OrderNumber, "status": o.Status, "currency": o.Currency, "total_minor": o.Total, "version": o.Version, "delivery_minor": o.DeliveryMinor, "required_advance_minor": o.RequiredAdvance}
	if m.Can(access.OrderRead, access.Target{BranchID: o.BranchID}) {
		item["courier"], err = getCourierTask(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, id)
		if err != nil {
			return nil, err
		}
	}
	if o.RecipientPhone != "" && o.Status == "ready" && m.Can(access.OrderUpdate, access.Target{BranchID: o.BranchID}) {
		state, err := q.ActiveExternalState(ctx, dbsql.ActiveExternalStateParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID, OrderID: id})
		if err != nil {
			return nil, err
		}
		if state != "" {
			// No external reference or recipient data leaves this sandbox state.
			item["external_delivery_state"] = state
		} else {
			items, err := q.ListCourierOptions(ctx, dbsql.ListCourierOptionsParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID})
			if err != nil {
				return nil, err
			}
			item["courier_options"] = items
		}
	}
	if m.Can(access.FinanceRecord, access.Target{BranchID: o.BranchID}) {
		items, err := q.ListCourierCash(ctx, dbsql.ListCourierCashParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID, OrderID: id})
		if err != nil {
			return nil, err
		}
		item["courier_cash"] = items
	}
	// The coordinates are contact data: only for the staff that sees customers
	// and for the assigned courier.
	if m.Allows(access.CustomerRead) || m.Can(access.DeliveryRead, access.Target{BranchID: o.BranchID, AssigneeID: o.Assignee}) && o.Assignee == m.UserID {
		item["location"] = location.Show(o.Location, o.RecipientPhone != "")
	}
	if m.Allows(access.CustomerRead) {
		item["contact"], item["recipient_name"], item["recipient_phone"], item["comment"] = o.Contact, o.RecipientName, o.RecipientPhone, o.BuyerComment
		people := customer.PeopleOf(o.Contact, o.RecipientName, o.RecipientPhone)
		item["orderer"], item["recipient"], item["other_recipient"] = people.Orderer, people.Recipient, people.Other
	}
	paid, err := q.GetPaidTotal(ctx, id)
	if err != nil {
		return nil, err
	}
	summary, err := payment.OrderSummary(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, id)
	if err != nil {
		return nil, err
	}
	state, err := s.orderProgress(ctx, t, []string{o.ID}, map[string]payment.Summary{o.ID: summary})
	if err != nil {
		return nil, err
	}
	item["payment"], item["quick_ready"] = summary, state[o.ID].readyStock
	item["handed_over_at"], item["next_actions"] = state[o.ID].handedAt, state[o.ID].next(m)
	item["payment_action"] = state[o.ID].payment(m, summary)
	item["paid_minor"] = strconv.FormatInt(paid, 10)
	item["can_confirm_no_money"] = m.Can(access.FinanceRecord, access.Target{BranchID: o.BranchID})
	item["can_refund_returns"] = m.Can(access.OrderRefund, access.Target{BranchID: o.BranchID})
	item["address"] = o.Address
	return item, s.orderDetails(ctx, t, m, id, item)
}
