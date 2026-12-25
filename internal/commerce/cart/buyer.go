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
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/location"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
	"github.com/khafiy-labs/tezroq-app/internal/modules/quote"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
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
	var full *plan.Refusal
	var db *pgconn.PgError
	switch {
	case errors.As(err, &known):
		return known
	// The buyer sees neither the plan nor its limit.
	case errors.As(err, &full):
		return buyerError{status: 409, code: "ORDER_UNAVAILABLE"}
	case errors.Is(err, plan.ErrSuspended):
		return buyerError{status: 409, code: "STORE_CLOSED"}
	case errors.As(err, &refused):
		return buyerError{status: refused.Status, code: refused.Code}
	case errors.Is(err, store.ErrClosed):
		return buyerError{status: 409, code: "STORE_CLOSED"}
	case errors.Is(err, pgx.ErrNoRows):
		return buyerError{status: 404, code: "NOT_FOUND"}
	case errors.Is(err, ErrConflict), errors.Is(err, payment.ErrConflict):
		return buyerError{status: 409, code: "IDEMPOTENCY_KEY_REUSED"}
	case errors.Is(err, ErrConfig), errors.Is(err, pricing.ErrPriceChanged):
		return buyerError{status: 409, code: "PRICE_CHANGED"}
	case errors.Is(err, errPaymentOption), errors.Is(err, payment.ErrMethod):
		return buyerError{status: 409, code: "PAYMENT_METHOD_UNAVAILABLE"}
	case errors.Is(err, errFulfillmentOption):
		return buyerError{status: 409, code: "FULFILLMENT_UNAVAILABLE"}
	case errors.Is(err, errOfferChanged):
		return buyerError{status: 409, code: "SALES_TERMS_CHANGED"}
	case errors.Is(err, errQuotePath):
		return buyerError{status: 409, code: "QUOTE_REQUIRED"}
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
	Comment   string `json:"comment,omitempty"`
	InquiryID string `json:"inquiry_id,omitempty"`
	// A preview can omit both options. An order needs them.
	PaymentOption     string `json:"payment_option_id,omitempty"`
	FulfillmentOption string `json:"fulfillment_option_id,omitempty"`
	Revision          string `json:"pricing_revision"`
	// Save keeps the contact and the address for the next order in this store.
	Save bool `json:"save,omitempty"`
	// point is the checked location with the time of the server.
	point *location.Point
	// trial marks the checkout that testCheckout rolls back.
	trial bool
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
			out, shop, err = shopInfo(r, tx, h, chi.URLParam(r, "slug"))
			return err
		})
		if err != nil {
			return nil, err
		}
		out["logo_url"] = shop.LogoURL(r.Context(), h.Media)
		return out, nil
	}))
	slots := api.NewLimiter(64)
	for _, route := range []string{"POST checkout/preview", "POST checkout", "POST checkout/test", "GET me/orders", "GET me/orders/{id}", "POST me/orders/{id}/payment-attempts",
		"GET me/profile", "DELETE me/profile", "POST me/contact", "GET me/test-mode"} {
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
		if route == "GET me/test-mode" || route == "GET me/profile" || route == "DELETE me/profile" || route == "POST me/contact" {
			testing, err := bot.IsTester(ctx, tx, shop.OrganizationID, shop.StoreID, telegram)
			if err != nil {
				return err
			}
			if route == "GET me/test-mode" {
				out = result{"test": testing}
				return nil
			}
			if testing {
				if route == "GET me/profile" {
					out = result{"saved": false, "name": "", "phone": "", "phone_verified": false, "username": "", "telegram_phone": "", "can_request_contact": false, "addresses": []any{}, "recipients": []any{}}
					return nil
				}
				return buyerError{status: 409, code: "TEST_MODE"}
			}
		}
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
		case "POST checkout/test":
			out, err = s.testCheckout(ctx, tx, session, r.Header.Get("Idempotency-Key"), shop, b)
		default:
			out, err = s.buyerCheckout(ctx, tx, session, r.Header.Get("Idempotency-Key"), route == "POST checkout", shop, b)
		}
		return err
	})
	return out, err
}

// shopInfo is what the Mini App needs before checkout. Everything in it is
// public after the first opening of the store.
func shopInfo(r *http.Request, t pgx.Tx, h store.Handler, slug string) (result, store.Shop, error) {
	ctx := r.Context()
	shop, err := store.OpenShop(ctx, t, slug)
	if err == nil {
		err = bot.CheckDraft(r, t, shop.OrganizationID, shop.StoreID, shop.State)
	}
	if err != nil {
		return nil, shop, err
	}
	current, err := shopOffer(ctx, t, shop)
	if err != nil {
		return nil, shop, err
	}
	questions, err := policy.LoadQuestions(ctx, t, shop.OrganizationID, shop.StoreID, shop.Sales, h.Chat, h.Bot != 0)
	if err != nil {
		return nil, shop, err
	}
	out := result{"name": shop.Name, "open": shop.Open, "state": shop.State, "require_name": shop.RequireName, "require_phone": shop.RequirePhone, "currency": shop.Currency,
		"sales_path": current.path(), "consultation": current.policy.Terms.Consultation, "inquiries": questions.Open(), "fulfillment_options": current.fulfillments(),
		"color": shop.Color, "description": shop.Description, "layout": shop.Layout, "comment": shop.Comment}
	// Public copy needs only this allowlisted business category/date preference.
	// Never expose the setup JSON or other private fields.
	setup, err := dbsql.New(t).GetStoreSetup(ctx, dbsql.GetStoreSetupParams{OrganizationID: shop.OrganizationID, StoreID: shop.StoreID})
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, shop, err
	}
	if err == nil {
		var answers struct {
			Industry    string `json:"industry"`
			Preparation string `json:"preparation"`
			Date        *bool  `json:"date"`
		}
		if json.Unmarshal(setup.Answers, &answers) == nil {
			switch answers.Industry {
			case "clothing", "confectionery", "cosmetics", "flowers", "furniture", "other":
				out["industry"] = answers.Industry
			}
			if answers.Date != nil {
				out["ask_date"] = *answers.Date
			} else if answers.Preparation == "ready" && (answers.Industry == "clothing" || answers.Industry == "cosmetics") {
				out["ask_date"] = false
			}
		}
	}
	return out, shop, nil
}

func shopOffer(ctx context.Context, t pgx.Tx, shop store.Shop) (offer, error) {
	row, err := dbsql.New(t).GetCheckoutStore(ctx, dbsql.GetCheckoutStoreParams{OrganizationID: shop.OrganizationID, ID: shop.StoreID})
	if err != nil {
		return offer{}, err
	}
	return loadOffer(ctx, t, Scope{shop.OrganizationID, shop.StoreID, shop.Currency}, row)
}

// lockBuyer serializes the checkouts and the profile changes of one account.
func lockBuyer(ctx context.Context, t pgx.Tx, org, telegram string) error {
	return dbsql.New(t).LockKey(ctx, strings.Join([]string{org, "buyer", telegram}, "/"))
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
			var prior dbsql.FindOrderByKeyRow
			prior, err = dbsql.New(t).FindOrderByKey(ctx, dbsql.FindOrderByKeyParams{OrganizationID: org, StoreID: shopID, ActorID: buyer.UserID, RequestKey: key})
			if err == nil {
				if !bytes.Equal(prior.RequestHash, hash[:]) {
					// This is the verified buyer's own earlier order in this store.
					// Do not create another order when a lost response is followed
					// by an edited basket or contact form.
					return nil, buyerError{409, "IDEMPOTENCY_KEY_REUSED", []any{result{"path": "order_id", "order_id": prior.ID}}}
				}
				return result{"order_id": prior.ID}, nil
			}
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
	}
	tester, err := bot.IsTester(ctx, t, org, shopID, session.Telegram)
	if err != nil {
		return nil, err
	}
	if sale && tester && !b.trial {
		return nil, buyerError{status: 409, code: "TEST_MODE"}
	}
	// A tester checks a closed store before buyers can order in it.
	if !shop.Open && (!tester || shop.Suspended) {
		return nil, store.ErrClosed
	}
	current, err := shopOffer(ctx, t, shop)
	if err != nil {
		return nil, err
	}
	if current.path() == policy.Quote {
		return nil, errQuotePath
	}
	if sale && b.FulfillmentOption == "" {
		return nil, buyerInvalid("fulfillment_option_id")
	}
	if sale && b.PaymentOption == "" {
		return nil, buyerInvalid("payment_option_id")
	}
	if err = b.check(shop); err != nil {
		return nil, err
	}
	s.Rates = current.rates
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
	req := CheckoutRequest{Draft: draft, Warehouse: shop.Warehouse, Contact: b.contact(), PricingRevision: b.Revision, SettingsVersion: shop.Settings, Comment: b.Comment,
		PaymentOption: b.PaymentOption, FulfillmentOption: b.FulfillmentOption, httpHash: &hash, buyer: true, trial: b.trial}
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
	// Without the option, the presence of the delivery details selects the way.
	way, err := current.fulfillment(req)
	if err != nil {
		return nil, err
	}
	quote, err := s.QuoteCheckout(req, time.Now())
	if err != nil {
		return nil, err
	}
	if !sale {
		if err = s.shortage(ctx, t, shop.Warehouse, variants, quantities); err != nil {
			return nil, err
		}
		payments := current.payments(way.Type, quote)
		return result{"test": tester, "payment_options": payments, "fulfillment_options": current.fulfillments(), "fulfillment_option_id": way.ID,
			"pricing_revision": current.revision(way.Type, quote, payments), "currency": s.Scope.Currency, "merchandise_minor": strconv.FormatInt(quote.Merchandise.Total, 10),
			"delivery_minor": strconv.FormatInt(quote.Delivery, 10), "total_minor": strconv.FormatInt(quote.Total, 10)}, nil
	}
	if priced, _, _ := strings.Cut(b.Revision, "."); quote.Version != priced {
		return nil, pricing.ErrPriceChanged
	}
	buyer, err := customer.EnsureBuyer(ctx, t, org, shopID, session)
	if err != nil {
		return nil, err
	}
	holds, err := dbsql.New(t).CountBuyerHolds(ctx, dbsql.CountBuyerHoldsParams{OrganizationID: org, StoreID: shopID, ActorID: buyer.UserID})
	if err != nil {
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
	if err == nil && b.InquiryID != "" && !b.trial {
		linked := make([]chat.InquiryLine, len(b.Lines))
		for i, l := range b.Lines {
			linked[i] = chat.InquiryLine{Variant: l.Variant, Quantity: l.Quantity}
		}
		err = chat.LinkInquiry(ctx, t, org, shopID, session.Telegram, b.InquiryID, id, linked)
	}
	if err == nil {
		// The order and the saved data succeed together or not at all.
		err = s.keep(ctx, t, session, buyer.CustomerID, b)
	}
	return created{"order_id": id}, err
}

// remaining is another variant of the product that the buyer can order now.
type remaining struct {
	Variant   string   `json:"variant_id"`
	Options   []string `json:"options"`
	Price     string   `json:"price_minor"`
	Available string   `json:"available"`
}

// shortage returns INSUFFICIENT_STOCK with the available quantity of each line
// and the remaining variants of its product.
func (s Service) shortage(ctx context.Context, t pgx.Tx, warehouse string, variants, quantities []string) error {
	short, err := inventory.Shortages(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, warehouse, variants, quantities)
	if err != nil || len(short) == 0 {
		return err
	}
	ids := make([]string, len(short))
	for i, x := range short {
		ids[i] = variants[x.Line]
	}
	rows, err := dbsql.New(t).ListRemainingVariants(ctx, dbsql.ListRemainingVariantsParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID,
		WarehouseID: warehouse, Basket: variants, Short: ids})
	if err != nil {
		return err
	}
	fields := make([]any, len(short))
	for i, x := range short {
		others := []remaining{}
		for _, row := range rows {
			// The database writes a UUID in lower case, the request may not.
			if strings.EqualFold(row.ShortID, ids[i]) {
				others = append(others, remaining{row.VariantID, row.Options, row.PriceMinor, row.Available})
			}
		}
		fields[i] = result{"path": "lines[" + strconv.Itoa(x.Line) + "].quantity", "variant_id": ids[i], "available": x.Available, "remaining": others}
	}
	return buyerError{409, "INSUFFICIENT_STOCK", fields}
}

// buyerOrders lists the newest orders of this buyer in this store first.
func (s Service) buyerOrders(r *http.Request, t pgx.Tx, telegram string) (any, error) {
	ctx, q := r.Context(), r.URL.Query()
	limit, ok := pageSize(q)
	if !ok {
		return nil, buyerInvalid("limit")
	}
	buyer, err := customer.FindBuyer(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, telegram)
	if errors.Is(err, pgx.ErrNoRows) {
		return result{"items": []any{}, "next_cursor": nil}, nil
	}
	if err != nil {
		return nil, err
	}
	rows, err := dbsql.New(t).ListBuyerOrders(ctx, dbsql.ListBuyerOrdersParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID, ActorID: buyer.UserID,
		Cursor: q.Get("cursor"), PageSize: int32(limit + 1)})
	if err != nil {
		return nil, err
	}
	var next any
	if len(rows) > limit {
		rows = rows[:limit]
		next = rows[limit-1].OrderID
	}
	ids := make([]string, len(rows))
	for i, row := range rows {
		ids[i] = row.OrderID
	}
	payments, err := payment.Summaries(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, ids)
	if err != nil {
		return nil, err
	}
	states, err := s.orderProgress(ctx, t, ids, payments)
	if err != nil {
		return nil, err
	}
	type item struct {
		dbsql.ListBuyerOrdersRow
		Payment      any        `json:"payment"`
		HandedOverAt *time.Time `json:"handed_over_at"`
	}
	items := make([]item, len(rows))
	for i, row := range rows {
		items[i] = item{row, payments[row.OrderID], states[row.OrderID].handedAt}
	}
	return result{"items": items, "next_cursor": next}, nil
}

// buyerOrder hides orders of other buyers and the reasons and notes of the staff.
func (s Service) buyerOrder(ctx context.Context, t pgx.Tx, telegram, id string) (any, error) {
	buyer, err := customer.FindBuyer(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, telegram)
	if err != nil {
		return nil, err
	}
	q := dbsql.New(t)
	order, err := q.GetBuyerOrder(ctx, dbsql.GetBuyerOrderParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID, ActorID: buyer.UserID, ID: id})
	if err != nil {
		return nil, err
	}
	point, err := q.GetOrderLocation(ctx, dbsql.GetOrderLocationParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID, OrderID: id})
	if err != nil {
		return nil, err
	}
	paid, err := payment.BuyerOrder(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, id)
	if err != nil {
		return nil, err
	}
	pickup, err := pickupView(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, id)
	if err != nil {
		return nil, err
	}
	state, err := s.orderProgress(ctx, t, []string{id}, nil)
	if err != nil {
		return nil, err
	}
	var deliveryStatus string
	if order.Delivery {
		task, err := getCourierTask(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, id)
		if err != nil {
			return nil, err
		}
		if task != nil {
			deliveryStatus = task.Status
		}
	}
	work, err := quote.TermsForOrder(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, id)
	return struct {
		dbsql.GetBuyerOrderRow
		customer.People
		// These three fields hide the raw columns of the row.
		Contact        *string             `json:"contact,omitempty"`
		RecipientName  *string             `json:"recipient_name,omitempty"`
		RecipientPhone *string             `json:"recipient_phone,omitempty"`
		Location       any                 `json:"location"`
		Payment        any                 `json:"payment"`
		Pickup         *dbsql.GetPickupRow `json:"pickup"`
		Work           *quote.WorkTerms    `json:"work,omitempty"`
		DeliveryStatus string              `json:"delivery_status,omitempty"`
		HandedOverAt   *time.Time          `json:"handed_over_at"`
		QuickReady     bool                `json:"quick_ready"`
	}{GetBuyerOrderRow: order, People: customer.PeopleOf(order.Contact, order.RecipientName, order.RecipientPhone),
		Location: location.Show(point, order.Delivery), Payment: paid, Pickup: pickup, Work: work, DeliveryStatus: deliveryStatus,
		HandedOverAt: state[order.OrderID].handedAt, QuickReady: state[order.OrderID].readyStock}, err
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
	out := receiptResult(attempt)
	if fresh {
		return created(out), err
	}
	return out, err
}
