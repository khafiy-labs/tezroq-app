package cart

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/location"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// maxHolds limits the unpaid orders of one buyer that keep stock from others.
const maxHolds = 10

// buyerError is an answer the Mini App can explain to the buyer.
type buyerError struct {
	status int
	code   string
	fields []any
}

func (e buyerError) Error() string { return e.code }

func buyerInvalid(path string) error {
	return buyerError{422, "INVALID_FIELD", []any{result{"path": path}}}
}

// buyerFailure hides everything that is not a known buyer answer.
func buyerFailure(err error) buyerError {
	var known buyerError
	var refused *api.Error
	var db *pgconn.PgError
	switch {
	case errors.As(err, &known):
		return known
	case errors.As(err, &refused):
		return buyerError{status: refused.Status, code: refused.Code}
	case errors.Is(err, pgx.ErrNoRows):
		return buyerError{status: 404, code: "NOT_FOUND"}
	case errors.Is(err, ErrConflict), errors.Is(err, payment.ErrConflict):
		return buyerError{status: 409, code: "IDEMPOTENCY_KEY_REUSED"}
	case errors.Is(err, ErrConfig), errors.Is(err, pricing.ErrPriceChanged):
		return buyerError{status: 409, code: "PRICE_CHANGED"}
	case errors.Is(err, payment.ErrMethod):
		return buyerError{status: 409, code: "PAYMENT_METHOD_UNAVAILABLE"}
	case errors.Is(err, payment.ErrMethodChanged):
		return buyerError{status: 409, code: "PAYMENT_METHOD_CHANGED"}
	case errors.Is(err, payment.ErrClosed):
		return buyerError{status: 409, code: "ORDER_CLOSED"}
	case errors.Is(err, payment.ErrNothingDue):
		return buyerError{status: 409, code: "NOTHING_DUE"}
	case errors.Is(err, payment.ErrSubmitted):
		return buyerError{status: 409, code: "RECEIPT_ALREADY_SENT"}
	case errors.Is(err, payment.ErrAttempt):
		return buyerError{status: 409, code: "ATTEMPT_CLOSED"}
	case errors.Is(err, payment.ErrAmount):
		return buyerError{status: 409, code: "AMOUNT_CHANGED"}
	case errors.Is(err, store.ErrMediaUnavailable):
		return buyerError{status: 503, code: "MEDIA_UNAVAILABLE"}
	case errors.Is(err, inventory.ErrStock):
		return buyerError{status: 409, code: "INSUFFICIENT_STOCK"}
	case errors.Is(err, ErrPending), errors.Is(err, inventory.ErrPending), transaction.Retryable(err):
		return buyerError{status: 409, code: "REQUEST_IN_PROGRESS"}
	case errors.Is(err, ErrDelivery):
		return buyerError{422, "INVALID_FIELD", []any{result{"path": "delivery"}}}
	case errors.Is(err, ErrScope), errors.Is(err, inventory.ErrInvalid), errors.As(err, &db) && strings.HasPrefix(db.Code, "22"):
		return buyerError{status: 422, code: "INVALID_REQUEST"}
	}
	return buyerError{status: 500, code: "INTERNAL_ERROR"}
}

func buyerReply(w http.ResponseWriter, r *http.Request, out any, err error) {
	status := 200
	if err != nil {
		e := buyerFailure(err)
		if e.fields == nil {
			e.fields = []any{}
		}
		status = e.status
		out = result{"error": result{"code": e.code, "message_key": "checkout." + strings.ToLower(e.code), "request_id": middleware.GetReqID(r.Context()), "fields": e.fields}}
	} else if made, ok := out.(created); ok {
		status = made.HTTPStatus()
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(out)
}

// buyerOrder is a checkout request. It carries no price: PricingRevision only
// confirms the server quote that the buyer saw.
type buyerOrder struct {
	Lines []struct {
		Variant  string `json:"variant_id"`
		Quantity string `json:"quantity"`
	} `json:"lines"`
	Name     string `json:"name"`
	Phone    string `json:"phone"`
	Delivery *struct {
		Address string `json:"address"`
		Zone    string `json:"zone"`
		// Location is omitted when the buyer confirmed no point on the map.
		Location *location.Input `json:"location,omitempty"`
	} `json:"delivery"`
	// Recipient is set only when another person receives the order.
	Recipient *struct {
		Name  string `json:"name"`
		Phone string `json:"phone"`
	} `json:"recipient"`
	// Comment is omitted when empty, so the hash of an order without it is stable.
	Comment string `json:"comment,omitempty"`
	// Payment is empty for a client that does not know the methods. It means
	// cash. Both fields are omitted when empty, like Comment.
	Payment        string `json:"payment_method,omitempty"`
	PaymentVersion *int64 `json:"payment_version,omitempty"`
	Revision       string `json:"pricing_revision"`
	// Save keeps the contact and the address for the next order in this store.
	Save bool `json:"save,omitempty"`
	// point is the checked location with the time of the server.
	point *location.Point
}

// check trims the input and normalizes phones.
func (b *buyerOrder) check(shop store.Shop) error {
	if len(b.Lines) == 0 || len(b.Lines) > 50 {
		return buyerInvalid("lines")
	}
	text := func(path string, value *string, required bool) error {
		*value = strings.TrimSpace(*value)
		if len(*value) > 1000 || required && *value == "" {
			return buyerInvalid(path)
		}
		return nil
	}
	phone := func(path string, value *string, required bool) error {
		if err := text(path, value, required); err != nil || *value == "" {
			return err
		}
		normalized, err := customer.NormalizePhone(*value)
		if err != nil {
			return buyerInvalid(path)
		}
		*value = normalized
		return nil
	}
	if err := text("name", &b.Name, shop.RequireName); err != nil {
		return err
	}
	if err := text("comment", &b.Comment, false); err != nil {
		return err
	}
	if strings.ContainsRune(b.Comment, 0) {
		return buyerInvalid("comment")
	}
	// The courier needs a phone even if the store does not ask for one.
	if err := phone("phone", &b.Phone, shop.RequirePhone || b.Delivery != nil && b.Recipient == nil); err != nil {
		return err
	}
	if p := b.Recipient; p != nil {
		if err := text("recipient.name", &p.Name, true); err != nil {
			return err
		}
		if err := phone("recipient.phone", &p.Phone, true); err != nil {
			return err
		}
	}
	if d := b.Delivery; d != nil {
		var err error
		if b.point, err = d.Location.Confirm(time.Now()); err != nil {
			return buyerInvalid("delivery.location")
		}
		return text("delivery.address", &d.Address, true)
	}
	return nil
}

func (b buyerOrder) contact() string {
	parts := []string{}
	for _, v := range []string{b.Name, b.Phone} {
		if v != "" {
			parts = append(parts, v)
		}
	}
	if len(parts) == 0 {
		return "Telegram"
	}
	return strings.Join(parts, ", ")
}

// registerBuyer mounts the Mini App routes. The slug selects a public store.
// Only the Telegram session cookie identifies the buyer.
func registerBuyer(router chi.Router, h store.Handler) {
	capacity := 1
	if h.DB != nil {
		capacity = max(1, int(h.DB.Config().MaxConns)/2)
	}
	limited := func(slots api.Limiter, next func(*http.Request) (any, error)) http.HandlerFunc {
		return slots.Wrap("checkout", "RATE_LIMITED", func(w http.ResponseWriter, r *http.Request) {
			out, err := next(r)
			buyerReply(w, r, out, err)
		})
	}
	router.Get("/api/v1/shop/{slug}", limited(api.NewLimiter(capacity), func(r *http.Request) (any, error) {
		var out result
		var shop store.Shop
		err := transaction.WithinRetryableTx(r.Context(), h.DB, func(tx pgx.Tx) (err error) {
			out, shop, err = shopInfo(r.Context(), tx, chi.URLParam(r, "slug"))
			return err
		})
		if err != nil {
			return nil, err
		}
		out["logo_url"] = shop.LogoURL(r.Context(), h.Media)
		return out, nil
	}))
	slots := api.NewLimiter(64)
	for _, route := range []string{"POST checkout/preview", "POST checkout", "GET me/orders", "GET me/orders/{id}", "POST me/orders/{id}/payment-attempts",
		"GET me/profile", "DELETE me/profile", "POST me/contact"} {
		method, path, _ := strings.Cut(route, " ")
		router.MethodFunc(method, "/api/v1/shop/{slug}/"+path, limited(slots, func(r *http.Request) (any, error) {
			var b buyerOrder
			if method != "GET" && (h.Origin == "" || r.Header.Get("Origin") != h.Origin) {
				return nil, buyerError{status: 403, code: "INVALID_ORIGIN"}
			}
			if method == "POST" {
				d := json.NewDecoder(io.LimitReader(r.Body, 1<<16))
				d.DisallowUnknownFields()
				var body any = &b
				if strings.HasPrefix(path, "me/") {
					// The server knows the order, the method and the amount.
					body = new(struct{})
				}
				if d.Decode(body) != nil || d.Decode(new(any)) != io.EOF {
					return nil, buyerError{status: 400, code: "INVALID_JSON"}
				}
			}
			return buyerRequest(r, h, route, b)
		}))
	}
	registerReceipt(router, h)
}

// withBuyer runs next for the Telegram account of the session in the tenant
// context of the store. The caller limits next to the own rows of the buyer.
func withBuyer(r *http.Request, h store.Handler, next func(tx pgx.Tx, s Service, shop store.Shop, session login.Buyer) error) error {
	ctx := r.Context()
	unauthorized := buyerError{status: 401, code: "UNAUTHORIZED"}
	cookie, err := r.Cookie("__Host-session")
	if err != nil || cookie.Value == "" {
		return unauthorized
	}
	return transaction.WithinRetryableTx(ctx, h.DB, func(tx pgx.Tx) error {
		shop, session, err := bot.Visit(r, tx, chi.URLParam(r, "slug"))
		if errors.Is(err, bot.ErrBuyer) {
			return unauthorized
		}
		if err != nil {
			return err
		}
		s := Service{Scope: Scope{OrganizationID: shop.OrganizationID, StoreID: shop.StoreID, Currency: shop.Currency}, Book: pricing.Book{}}
		return next(tx, s, shop, session)
	})
}

func buyerRequest(r *http.Request, h store.Handler, route string, b buyerOrder) (any, error) {
	ctx := r.Context()
	var out any
	err := withBuyer(r, h, func(tx pgx.Tx, s Service, shop store.Shop, session login.Buyer) (err error) {
		telegram := session.Telegram
		switch route {
		case "GET me/orders":
			out, err = s.buyerOrders(r, tx, telegram)
		case "GET me/orders/{id}":
			out, err = s.buyerOrder(ctx, tx, telegram, chi.URLParam(r, "id"))
		case "POST me/orders/{id}/payment-attempts":
			out, err = s.buyerAttempt(ctx, tx, telegram, chi.URLParam(r, "id"), r.Header.Get("Idempotency-Key"))
		case "GET me/profile":
			out, err = s.buyerProfile(ctx, tx, session, h.Bot)
		case "DELETE me/profile":
			out, err = s.forgetProfile(ctx, tx, session)
		case "POST me/contact":
			out, err = s.askContact(ctx, tx, session, h.Bot)
		default:
			out, err = s.buyerCheckout(ctx, tx, session, r.Header.Get("Idempotency-Key"), route == "POST checkout", shop, b)
		}
		return err
	})
	return out, err
}

// shopInfo is what the Mini App needs before checkout. Everything in it is public.
func shopInfo(ctx context.Context, t pgx.Tx, slug string) (result, store.Shop, error) {
	shop, err := store.OpenShop(ctx, t, slug)
	if err != nil {
		return nil, shop, err
	}
	rates, offered, err := deliveryRates(ctx, t, shop)
	if err != nil {
		return nil, shop, err
	}
	out := result{"name": shop.Name, "open": shop.Open, "require_name": shop.RequireName, "require_phone": shop.RequirePhone, "currency": shop.Currency, "delivery": nil,
		"color": shop.Color, "description": shop.Description, "layout": shop.Layout, "comment": shop.Comment}
	if offered {
		zones := []any{}
		for zone, fee := range rates.Zones {
			zones = append(zones, result{"zone": zone, "fee_minor": strconv.FormatInt(fee, 10)})
		}
		out["delivery"] = result{"flat_minor": strconv.FormatInt(rates.Flat, 10), "free_from_minor": strconv.FormatInt(rates.FreeFrom, 10), "zones": zones}
	}
	return out, shop, nil
}

// deliveryRates also reports whether the store offers delivery. Without rates
// the fee is unknown, and a zero fee would promise free delivery.
func deliveryRates(ctx context.Context, t pgx.Tx, shop store.Shop) (DeliveryRates, bool, error) {
	var rates DeliveryRates
	var offered bool
	err := t.QueryRow(ctx, "SELECT delivery_rates,delivery_rates<>'{}'::jsonb FROM tezroq.stores WHERE organization_id=$1 AND id=$2", shop.OrganizationID, shop.StoreID).Scan(&rates, &offered)
	return rates, offered, err
}

// lockBuyer serializes the checkouts and the profile changes of one account.
func lockBuyer(ctx context.Context, t pgx.Tx, org, telegram string) error {
	_, err := t.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))", strings.Join([]string{org, "buyer", telegram}, "/"))
	return err
}

func (s Service) buyerCheckout(ctx context.Context, t pgx.Tx, session login.Buyer, key string, sale bool, shop store.Shop, b buyerOrder) (any, error) {
	org, shopID := s.Scope.OrganizationID, s.Scope.StoreID
	body, err := json.Marshal(b)
	if err != nil {
		return nil, err
	}
	hash := sha256.Sum256(body)
	if sale {
		if strings.TrimSpace(key) == "" || len(key) > 128 {
			return nil, buyerInvalid("Idempotency-Key")
		}
		// Serialize checkouts of one buyer. A repeated tap waits here and then
		// finds the committed order, even if the store or price changed since.
		if err = lockBuyer(ctx, t, org, session.Telegram); err != nil {
			return nil, err
		}
		buyer, err := customer.FindBuyer(ctx, t, org, shopID, session.Telegram)
		if err == nil {
			var id string
			var prior []byte
			err = t.QueryRow(ctx, "SELECT id::text,request_hash FROM tezroq.orders WHERE organization_id=$1 AND store_id=$2 AND actor_id=$3 AND request_key=$4", org, shopID, buyer.UserID, key).Scan(&id, &prior)
			if err == nil {
				if !bytes.Equal(prior, hash[:]) {
					// This is the verified buyer's own earlier order in this store.
					// Do not create another order when a lost response is followed
					// by an edited basket or contact form.
					return nil, buyerError{409, "IDEMPOTENCY_KEY_REUSED", []any{result{"path": "order_id", "order_id": id}}}
				}
				return result{"order_id": id}, nil
			}
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	if !shop.Open {
		return nil, buyerError{status: 409, code: "STORE_CLOSED"}
	}
	if err = b.check(shop); err != nil {
		return nil, err
	}
	var offered bool
	if s.Rates, offered, err = deliveryRates(ctx, t, shop); err != nil {
		return nil, err
	}
	if b.Delivery != nil && !offered {
		return nil, ErrDelivery
	}
	if s.AdvanceBPS, s.AdvanceMinor, err = store.AdvancePolicy(ctx, t, org, shopID, shop.Settings); err != nil {
		return nil, err
	}
	variants, quantities := make([]string, len(b.Lines)), make([]string, len(b.Lines))
	for i, line := range b.Lines {
		variants[i], quantities[i] = line.Variant, line.Quantity
	}
	if err = s.loadBook(ctx, t, variants); errors.Is(err, pgx.ErrNoRows) {
		return nil, buyerError{status: 409, code: "PRODUCT_UNAVAILABLE"}
	} else if err != nil {
		return nil, err
	}
	c, err := s.New()
	if err != nil {
		return nil, err
	}
	for i, id := range variants {
		// The variant is the line ID, so a repeated variant is refused.
		c.lines = append(c.lines, pricing.OrderLine{ID: id, Selection: pricing.Selection{VariantID: id, Unit: s.Book[id].Unit, Quantity: quantities[i]}})
	}
	draft, err := s.Buyer(c)
	if err != nil {
		return nil, buyerInvalid("lines")
	}
	req := CheckoutRequest{Draft: draft, Warehouse: shop.Warehouse, Contact: b.contact(), PricingRevision: b.Revision, SettingsVersion: shop.Settings, Comment: b.Comment, PaymentMethod: b.Payment, PaymentVersion: b.PaymentVersion, httpHash: &hash, buyer: true}
	if req.PaymentMethod == "" {
		req.PaymentMethod = payment.Cash
	}
	if d := b.Delivery; d != nil {
		req.Location = b.point
		req.Address, req.Delivery = d.Address, &Delivery{Zone: d.Zone, Phone: b.Phone}
	}
	if p := b.Recipient; p != nil {
		if req.Delivery != nil {
			req.Delivery.Phone, req.Recipient = p.Phone, p.Name
		} else {
			// orders.recipient_phone marks a delivery, so keep the phone here.
			req.Recipient = p.Name + ", " + p.Phone
		}
	}
	quote, err := s.QuoteCheckout(req, time.Now())
	if err != nil {
		return nil, err
	}
	if !sale {
		if err = s.shortage(ctx, t, shop.Warehouse, variants, quantities); err != nil {
			return nil, err
		}
		choices, err := payment.Choices(ctx, t, org, shopID, quote.Total, quote.Advance)
		if err != nil {
			return nil, err
		}
		return result{"payment_methods": choices, "pricing_revision": quote.Version, "currency": s.Scope.Currency, "merchandise_minor": strconv.FormatInt(quote.Merchandise.Total, 10),
			"delivery_minor": strconv.FormatInt(quote.Delivery, 10), "total_minor": strconv.FormatInt(quote.Total, 10), "advance_minor": strconv.FormatInt(quote.Advance, 10)}, nil
	}
	if quote.Version != b.Revision {
		return nil, pricing.ErrPriceChanged
	}
	buyer, err := customer.EnsureBuyer(ctx, t, org, shopID, session)
	if err != nil {
		return nil, err
	}
	var holds int
	if err = t.QueryRow(ctx, `SELECT count(*) FROM tezroq.orders o JOIN tezroq.reservations r
 ON (r.organization_id,r.store_id,r.id)=(o.organization_id,o.store_id,o.reservation_id)
 WHERE o.organization_id=$1 AND o.store_id=$2 AND o.actor_id=$3 AND o.status='pending' AND r.status='active' AND r.expires_at>clock_timestamp()`, org, shopID, buyer.UserID).Scan(&holds); err != nil {
		return nil, err
	}
	if holds >= maxHolds {
		return nil, buyerError{status: 429, code: "TOO_MANY_ORDERS"}
	}
	req.CustomerID = buyer.CustomerID
	id, err := s.Checkout(ctx, t, buyer.UserID, key, req)
	if errors.Is(err, inventory.ErrStock) {
		// Checkout rolled back to its savepoint, so the transaction still reads.
		if short := s.shortage(ctx, t, shop.Warehouse, variants, quantities); short != nil {
			return nil, short
		}
	}
	if err == nil {
		// The order and the saved data succeed together or not at all.
		err = s.keep(ctx, t, session, buyer.CustomerID, b)
	}
	return created{"order_id": id}, err
}

// shortage returns INSUFFICIENT_STOCK with the available quantity of each line.
func (s Service) shortage(ctx context.Context, t pgx.Tx, warehouse string, variants, quantities []string) error {
	short, err := inventory.Shortages(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, warehouse, variants, quantities)
	if err != nil || len(short) == 0 {
		return err
	}
	fields := make([]any, len(short))
	for i, x := range short {
		fields[i] = result{"path": "lines[" + strconv.Itoa(x.Line) + "].quantity", "variant_id": variants[x.Line], "available": x.Available}
	}
	return buyerError{409, "INSUFFICIENT_STOCK", fields}
}

const buyerItems = `(SELECT json_agg(json_build_object('variant_id',i.variant_id,'name',i.name,
 'options',ARRAY(SELECT v FROM unnest(i.combination) WITH ORDINALITY c(v,n) WHERE n%2=0 ORDER BY n),
 'quantity',trim_scale(i.quantity)::text,'unit',i.unit,'total_minor',(i.gross-i.discount)::text) ORDER BY i.line_no)
 FROM tezroq.order_items i WHERE (i.organization_id,i.store_id,i.order_id)=(o.organization_id,o.store_id,o.id))`

// buyerOrders lists the newest orders of this buyer in this store first.
func (s Service) buyerOrders(r *http.Request, t pgx.Tx, telegram string) (any, error) {
	ctx, q := r.Context(), r.URL.Query()
	limit := 25
	if q.Has("limit") {
		n, err := strconv.Atoi(q.Get("limit"))
		if err != nil || n < 1 || n > 100 {
			return nil, buyerInvalid("limit")
		}
		limit = n
	}
	buyer, err := customer.FindBuyer(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, telegram)
	if errors.Is(err, pgx.ErrNoRows) {
		return result{"items": []any{}, "next_cursor": nil}, nil
	}
	if err != nil {
		return nil, err
	}
	rows, err := t.Query(ctx, `SELECT o.id::text AS order_id,o.status,o.currency,o.total::text AS total_minor,h.created_at,`+buyerItems+` AS lines
 FROM tezroq.orders o JOIN tezroq.order_history h ON (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) AND h.version=1
 WHERE o.organization_id=$1 AND o.store_id=$2 AND o.actor_id=$3 AND ($4='' OR (h.created_at,o.id)<(
 SELECT x.created_at,x.order_id FROM tezroq.order_history x WHERE x.organization_id=$1 AND x.store_id=$2 AND x.actor_id=$3 AND x.order_id=nullif($4,'')::uuid AND x.version=1))
 ORDER BY h.created_at DESC,o.id DESC LIMIT $5`, s.Scope.OrganizationID, s.Scope.StoreID, buyer.UserID, q.Get("cursor"), limit+1)
	if err != nil {
		return nil, err
	}
	items, err := pgx.CollectRows(rows, pgx.RowToMap)
	if err != nil {
		return nil, err
	}
	var next any
	if len(items) > limit {
		items = items[:limit]
		next = items[limit-1]["order_id"]
	}
	ids := make([]string, len(items))
	for i, item := range items {
		ids[i] = item["order_id"].(string)
	}
	payments, err := payment.Summaries(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, ids)
	if err != nil {
		return nil, err
	}
	for i, id := range ids {
		items[i]["payment"] = payments[id]
	}
	return result{"items": items, "next_cursor": next}, nil
}

// buyerOrder hides orders of other buyers and the reasons and notes of the staff.
func (s Service) buyerOrder(ctx context.Context, t pgx.Tx, telegram, id string) (any, error) {
	buyer, err := customer.FindBuyer(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, telegram)
	if err != nil {
		return nil, err
	}
	rows, err := t.Query(ctx, `SELECT o.id::text AS order_id,o.status,o.currency,o.total::text AS total_minor,o.delivery_minor::text AS delivery_minor,
 o.required_advance::text AS advance_minor,o.recipient_phone IS NOT NULL AS delivery,o.buyer_comment AS comment,
 (SELECT address FROM tezroq.order_history a WHERE (a.organization_id,a.store_id,a.order_id)=(o.organization_id,o.store_id,o.id) ORDER BY version DESC LIMIT 1) AS address,
 (SELECT json_agg(json_build_object('status',a.status,'at',a.created_at) ORDER BY a.version) FROM tezroq.order_history a
 WHERE (a.organization_id,a.store_id,a.order_id)=(o.organization_id,o.store_id,o.id) AND a.status IS DISTINCT FROM a.previous_status AND a.edit_key IS NULL) AS history,`+buyerItems+` AS lines
 FROM tezroq.orders o WHERE o.organization_id=$1 AND o.store_id=$2 AND o.actor_id=$3 AND o.id::text=$4`, s.Scope.OrganizationID, s.Scope.StoreID, buyer.UserID, id)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectExactlyOneRow(rows, pgx.RowToMap)
	if err != nil {
		return nil, err
	}
	var point *location.Point
	if err = t.QueryRow(ctx, "SELECT location FROM tezroq.order_history WHERE organization_id=$1 AND store_id=$2 AND order_id=$3 ORDER BY version DESC LIMIT 1", s.Scope.OrganizationID, s.Scope.StoreID, id).Scan(&point); err != nil {
		return nil, err
	}
	out["location"] = location.Show(point, out["delivery"] == true)
	out["payment"], err = payment.BuyerOrder(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, id)
	return out, err
}

// buyerAttempt starts the payment of an own order.
func (s Service) buyerAttempt(ctx context.Context, t pgx.Tx, telegram, id, key string) (any, error) {
	if strings.TrimSpace(key) != key || key == "" || len(key) > 128 {
		return nil, buyerInvalid("Idempotency-Key")
	}
	buyer, err := customer.FindBuyer(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, telegram)
	if err != nil {
		return nil, err
	}
	attempt, fresh, err := payment.StartAttempt(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, buyer.UserID, id, key)
	out := result{"attempt_id": attempt.ID, "status": attempt.Status, "amount_minor": minorText(attempt.Minor), "currency": attempt.Currency}
	if fresh {
		return created(out), err
	}
	return out, err
}
