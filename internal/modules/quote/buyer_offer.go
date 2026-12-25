package quote

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"reflect"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// OfferLineInput uses string minor units, so browser number rounding is absent.
// A custom line has no catalog variant; a catalog line's name comes from the server.
type OfferLineInput struct {
	Variant   string `json:"variant_id,omitempty"`
	Name      string `json:"name,omitempty"`
	Quantity  int    `json:"quantity"`
	UnitPrice int64  `json:"unit_minor,string"`
	Discount  int64  `json:"discount_minor,string"`
}
type OfferDraft struct {
	Expected       int              `json:"expected_version"`
	Lines          []OfferLineInput `json:"lines"`
	Fulfillment    string           `json:"fulfillment"`
	Address        string           `json:"address"`
	Phone          string           `json:"phone,omitempty"`
	Delivery       int64            `json:"delivery_minor,string"`
	ReadyAt        time.Time        `json:"ready_at"`
	Method         string           `json:"payment_method"`
	Timing         string           `json:"timing"`
	AdvancePercent int              `json:"advance_percent"`
	AdvanceBasis   string           `json:"advance_basis,omitempty"`
	AdvanceFixed   *int64           `json:"advance_fixed_minor,string,omitempty"`
	SlotID         string           `json:"slot_id,omitempty"`
	SlotUnits      int64            `json:"slot_units,omitempty"`
}
type OfferLine struct {
	OfferLineInput
	Unit         string   `json:"unit"`
	Options      []string `json:"options,omitempty"`
	CatalogPrice *int64   `json:"catalog_price_minor,omitempty"`
	Track        bool     `json:"tracks_stock"`
}
type Agreement struct {
	RequestedDate   string           `json:"requested_date,omitempty"`
	Lines           []OfferLine      `json:"lines"`
	Fulfillment     string           `json:"fulfillment"`
	Address         string           `json:"address"`
	Phone           string           `json:"phone,omitempty"`
	Delivery        int64            `json:"delivery_minor,string"`
	ReadyAt         time.Time        `json:"ready_at"`
	Method          string           `json:"payment_method"`
	Timing          string           `json:"timing"`
	AdvancePercent  int              `json:"advance_percent"`
	AdvanceBasis    string           `json:"advance_basis,omitempty"`
	AdvanceFixed    *int64           `json:"advance_fixed_minor,string,omitempty"`
	Total           int64            `json:"total_minor,string"`
	Due             int64            `json:"due_minor,string"`
	Currency        string           `json:"currency"`
	PolicyVersion   int64            `json:"policy_version"`
	SettingsVersion int64            `json:"settings_version"`
	MethodVersion   int64            `json:"method_version"`
	Warehouse       string           `json:"warehouse_id"`
	Deadlines       policy.Deadlines `json:"deadlines"`
	SlotID          string           `json:"slot_id,omitempty"`
	SlotUnits       int64            `json:"slot_units,omitempty"`
}
type BuyerOffer struct {
	ID         string    `json:"id"`
	InquiryID  string    `json:"inquiry_id"`
	Version    int       `json:"version"`
	Status     string    `json:"status"`
	ValidUntil time.Time `json:"valid_until"`
	Agreement  Agreement `json:"agreement"`
	OrderID    *string   `json:"order_id"`
}

func quoteShop(ctx context.Context, tx pgx.Tx, org, shop string) (store.Shop, error) {
	var slug string
	if err := tx.QueryRow(ctx, `SELECT slug FROM tezroq.stores WHERE organization_id=$1 AND id=$2`, org, shop).Scan(&slug); err != nil {
		return store.Shop{}, err
	}
	return store.OpenShop(ctx, tx, slug)
}
func getMethod(ctx context.Context, tx pgx.Tx, org, shop, method, timing string) (payment.Method, error) {
	ms, err := payment.Methods(ctx, tx, org, shop)
	if err != nil {
		return payment.Method{}, err
	}
	for _, m := range ms {
		if m.Name == method && m.Issue == "" && ((timing == policy.Receipt && m.OnReceipt) || ((timing == policy.Advance || timing == policy.Full) && m.Prepaid)) {
			return m, nil
		}
	}
	return payment.Method{}, ErrInvalid
}
func checkedLine(ctx context.Context, tx pgx.Tx, shop store.Shop, l OfferLineInput) (OfferLine, error) {
	if l.Quantity < 1 || l.Quantity > 99 || l.UnitPrice <= 0 || l.UnitPrice > math.MaxInt64/int64(l.Quantity) || l.Discount < 0 || l.Discount > l.UnitPrice*int64(l.Quantity) {
		return OfferLine{}, ErrInvalid
	}
	out := OfferLine{OfferLineInput: l, Unit: "dona"}
	if l.Variant == "" {
		out.Name = strings.TrimSpace(l.Name)
		if out.Name == "" || len(out.Name) > 300 || (!shop.MadeToOrder && shop.TracksStock) {
			return OfferLine{}, ErrInvalid
		}
		return out, nil
	}
	var id pgtype.UUID
	if id.Scan(l.Variant) != nil || !id.Valid {
		return OfferLine{}, ErrInvalid
	}
	out.Variant = id.String()
	out.Track = shop.TracksStock
	err := tx.QueryRow(ctx, `SELECT p.name,p.unit,v.combination,v.price_minor FROM tezroq.variants v JOIN tezroq.products p ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id) WHERE v.organization_id=$1 AND v.store_id=$2 AND v.id=$3 AND v.active AND p.status='published' FOR SHARE OF v,p`, shop.OrganizationID, shop.StoreID, out.Variant).Scan(&out.Name, &out.Unit, &out.Options, &out.CatalogPrice)
	if errors.Is(err, pgx.ErrNoRows) {
		return OfferLine{}, ErrStale
	}
	return out, err
}
func makeAgreement(ctx context.Context, tx pgx.Tx, shop store.Shop, d OfferDraft) (Agreement, error) {
	a := Agreement{Fulfillment: d.Fulfillment, Address: strings.TrimSpace(d.Address), Phone: d.Phone, Delivery: d.Delivery, ReadyAt: d.ReadyAt.UTC(), Method: d.Method, Timing: d.Timing, AdvancePercent: d.AdvancePercent, AdvanceBasis: d.AdvanceBasis, AdvanceFixed: d.AdvanceFixed, Currency: shop.Currency, SettingsVersion: shop.Settings, Warehouse: shop.Warehouse, Lines: []OfferLine{}}
	if len(d.Lines) == 0 || len(d.Lines) > 50 || a.Address == "" || len(a.Address) > 500 || a.Delivery < 0 || !a.ReadyAt.After(time.Now()) || a.Fulfillment != policy.Pickup && a.Fulfillment != policy.Delivery {
		return a, ErrInvalid
	}
	if a.Fulfillment == policy.Pickup {
		if a.Delivery != 0 || a.Phone != "" {
			return a, ErrInvalid
		}
	} else if a.Phone == "" {
		return a, ErrInvalid
	}
	p, err := policy.Active(ctx, tx, shop.OrganizationID, shop.StoreID)
	if err != nil {
		return a, err
	}
	if p.Terms.Path != policy.Quote {
		return a, ErrOffers
	}
	if (p.Terms.Pickup || p.Terms.Delivery) && !p.Offers(a.Fulfillment) {
		return a, ErrInvalid
	}
	a.Deadlines = p.Terms.EffectiveDeadlines()
	a.PolicyVersion = p.Version
	m, err := getMethod(ctx, tx, shop.OrganizationID, shop.StoreID, a.Method, a.Timing)
	if err != nil {
		return a, err
	}
	a.MethodVersion = m.Version
	if a.Timing == policy.Full {
		a.AdvancePercent = 100
	} else if a.Timing == policy.Receipt {
		a.AdvancePercent = 0
	} else if a.Timing != policy.Advance {
		return a, ErrInvalid
	}
	a.Total = a.Delivery
	seen := map[string]bool{}
	for _, l := range d.Lines {
		line, err := checkedLine(ctx, tx, shop, l)
		if err != nil {
			return a, err
		}
		if line.Variant != "" && seen[line.Variant] {
			return a, ErrInvalid
		}
		seen[line.Variant] = true
		gross := line.UnitPrice*int64(line.Quantity) - line.Discount
		if a.Total > math.MaxInt64-gross {
			return a, ErrInvalid
		}
		a.Total += gross
		a.Lines = append(a.Lines, line)
	}
	if a.Total <= 0 {
		return a, ErrInvalid
	}
	a.Due, err = IndividualDue(a.Total, a.Delivery, a.Timing, a.AdvanceBasis, a.AdvancePercent, a.AdvanceFixed)
	if err != nil {
		return a, err
	}
	// The order may use a manually agreed date when no calendar applies. For
	// made-to-order work in a configured calendar, choose an actual slot.
	_, configured, err := inventory.QuoteSlots(ctx, tx, shop.OrganizationID, shop.StoreID)
	if err != nil {
		return a, err
	}
	hasCustom := false
	for _, l := range a.Lines {
		if !l.Track {
			hasCustom = true
		}
	}
	if d.SlotID == "" {
		if d.SlotUnits != 0 || configured && shop.MadeToOrder && hasCustom {
			return a, ErrInvalid
		}
	} else {
		var key pgtype.UUID
		if key.Scan(d.SlotID) != nil || !key.Valid || d.SlotUnits < 1 || d.SlotUnits > 99999 {
			return a, ErrInvalid
		}
		a.SlotID, a.SlotUnits = key.String(), d.SlotUnits
		starts, e := inventory.CheckQuoteSlot(ctx, tx, shop.OrganizationID, shop.StoreID, inventory.SlotRequest{ID: a.SlotID, Units: a.SlotUnits})
		if e != nil {
			return a, e
		}
		if !starts.Equal(a.ReadyAt) {
			return a, ErrStale
		}
	}
	return a, nil
}

// SendOffer creates a buyer-bound quote from one actual inquiry and versions its exact terms.
// No stock, order, payment, or provider request is made here.
func (s Service) SendOffer(ctx context.Context, tx pgx.Tx, inquiry string, d OfferDraft) (BuyerOffer, error) {
	var out BuyerOffer
	if err := store.Scope(ctx, tx, s.Actor, s.Organization, s.Store); err != nil {
		return out, err
	}
	shop, err := quoteShop(ctx, tx, s.Organization, s.Store)
	if err != nil {
		return out, err
	}
	if shop.Suspended {
		return out, ErrOffers
	}
	if err = s.scope(ctx, tx, access.OrderCreate, shop.Warehouse); err != nil {
		return out, err
	}
	member, err := access.Load(ctx, tx, s.Organization, s.Store, s.Actor)
	if err != nil {
		return out, err
	}
	if !member.Allows(access.ChatRead) || !member.Allows(access.ChatWrite) {
		return out, ErrDenied
	}
	if err = s.offers(ctx, tx); err != nil {
		return out, err
	}
	var telegram, text, requestedDate string
	var linked *string
	err = tx.QueryRow(ctx, `SELECT telegram_id,body,order_id::text,coalesce(inquiry_requested_date::text,'') FROM tezroq.chat_messages WHERE organization_id=$1 AND store_id=$2 AND id::text=$3 AND inquiry_key IS NOT NULL`, s.Organization, s.Store, inquiry).Scan(&telegram, &text, &linked, &requestedDate)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, ErrNotFound
	}
	if err != nil {
		return out, err
	}
	if linked != nil {
		return out, ErrStale
	}
	// Serializes the first send of an inquiry. It is not a money or stock lock.
	if err = dbsql.New(tx).LockKey(ctx, strings.Join([]string{s.Organization, s.Store, "quote-inquiry", inquiry}, "/")); err != nil {
		return out, err
	}
	var id, status string
	var version int
	err = tx.QueryRow(ctx, `SELECT id::text,status,version FROM tezroq.quotes WHERE organization_id=$1 AND store_id=$2 AND inquiry_id::text=$3 FOR UPDATE`, s.Organization, s.Store, inquiry).Scan(&id, &status, &version)
	if errors.Is(err, pgx.ErrNoRows) {
		if d.Expected != 0 {
			return out, ErrStale
		}
		err = tx.QueryRow(ctx, `INSERT INTO tezroq.quotes(organization_id,store_id,warehouse_id,contact,request,actor_id,inquiry_id,buyer_telegram) VALUES($1,$2,$3,'Telegram',$4,$5,$6,$7) RETURNING id::text`, s.Organization, s.Store, shop.Warehouse, text, s.Actor, inquiry, telegram).Scan(&id)
		status = "requested"
	}
	if err != nil {
		return out, err
	}
	if version != d.Expected || status != "requested" && status != "quoted" && status != "expired" && status != "rejected" {
		return out, ErrStale
	}
	// Only a new offer checks the phone. The buyer can accept a sent offer with
	// a phone that an older rule permitted.
	if d.Fulfillment == policy.Delivery {
		if d.Phone, err = customer.NormalizePhone(d.Phone); err != nil {
			return out, err
		}
	}
	a, err := makeAgreement(ctx, tx, shop, d)
	if err != nil {
		return out, err
	}
	a.RequestedDate = requestedDate
	raw, err := json.Marshal(a)
	if err != nil {
		return out, err
	}
	next := version + 1
	var until time.Time
	err = tx.QueryRow(ctx, `INSERT INTO tezroq.quote_versions(organization_id,store_id,quote_id,version,total,currency,advance_percent,valid_until,actor_id,agreement) VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+$8::int*interval '1 minute',$9,$10) RETURNING valid_until`, s.Organization, s.Store, id, next, a.Total, a.Currency, a.AdvancePercent, a.Deadlines.Quote, s.Actor, raw).Scan(&until)
	if err != nil {
		return out, err
	}
	_, err = tx.Exec(ctx, `UPDATE tezroq.quotes SET status='quoted',version=$4 WHERE organization_id=$1 AND store_id=$2 AND id=$3`, s.Organization, s.Store, id, next)
	if err != nil {
		return out, err
	}
	return BuyerOffer{ID: id, InquiryID: inquiry, Version: next, Status: "quoted", ValidUntil: until, Agreement: a}, outbox.Publish(ctx, tx, s.Organization, s.Store, "chat.updated.v1", "")
}

const buyerOfferSQL = `SELECT q.id::text,q.inquiry_id::text,q.version,CASE WHEN q.status='quoted' AND v.valid_until<=clock_timestamp() THEN 'expired' ELSE q.status END,v.valid_until,v.agreement,q.order_id::text FROM tezroq.quotes q JOIN tezroq.quote_versions v ON (v.organization_id,v.store_id,v.quote_id,v.version)=(q.organization_id,q.store_id,q.id,q.version) WHERE q.organization_id=$1 AND q.store_id=$2 AND q.buyer_telegram=$3 AND v.agreement IS NOT NULL`

func scanOffer(row pgx.Row) (BuyerOffer, error) {
	var o BuyerOffer
	var raw []byte
	err := row.Scan(&o.ID, &o.InquiryID, &o.Version, &o.Status, &o.ValidUntil, &raw, &o.OrderID)
	if err != nil {
		return o, err
	}
	err = json.Unmarshal(raw, &o.Agreement)
	return o, err
}
func BuyerOffers(ctx context.Context, tx pgx.Tx, shop store.Shop, session login.Buyer) ([]BuyerOffer, error) {
	rows, err := tx.Query(ctx, buyerOfferSQL+` ORDER BY v.created_at DESC LIMIT 50`, shop.OrganizationID, shop.StoreID, session.Telegram)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (BuyerOffer, error) { return scanOffer(r) })
}
func BuyerOfferAt(ctx context.Context, tx pgx.Tx, shop store.Shop, session login.Buyer, id string, lock bool) (BuyerOffer, error) {
	q := buyerOfferSQL + ` AND q.id::text=$4`
	if lock {
		q += ` FOR UPDATE OF q`
	}
	out, err := scanOffer(tx.QueryRow(ctx, q, shop.OrganizationID, shop.StoreID, session.Telegram, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return out, ErrNotFound
	}
	return out, err
}

// AcceptBuyer locks the current version and verified account. A lost response repeats
// the same order even after expiry/closure; new acceptance rechecks resources/terms.
func AcceptBuyer(ctx context.Context, tx pgx.Tx, shop store.Shop, session login.Buyer, id string, version int) (string, error) {
	org, st := shop.OrganizationID, shop.StoreID
	// Same lock as direct checkout/profile creation.
	if err := dbsql.New(tx).LockKey(ctx, strings.Join([]string{org, "buyer", session.Telegram}, "/")); err != nil {
		return "", err
	}
	o, err := BuyerOfferAt(ctx, tx, shop, session, id, true)
	if err != nil {
		return "", err
	}
	if o.Version != version {
		return "", ErrStale
	}
	if o.OrderID != nil {
		return *o.OrderID, nil
	}
	if o.Status == "expired" {
		return "", ErrExpired
	}
	if o.Status != "quoted" {
		return "", ErrStale
	}
	sales, err := store.HoldSales(ctx, tx, org, st)
	if err != nil {
		return "", err
	}
	if !sales.Offers() || shop.Suspended {
		return "", ErrOffers
	}
	// Rebuild the terms with the same inputs and live catalog. Changes have to be offered again.
	a := o.Agreement
	d := OfferDraft{Expected: version, Lines: []OfferLineInput{}, Fulfillment: a.Fulfillment, Address: a.Address, Phone: a.Phone, Delivery: a.Delivery, ReadyAt: a.ReadyAt, Method: a.Method, Timing: a.Timing, AdvancePercent: a.AdvancePercent, AdvanceBasis: a.AdvanceBasis, AdvanceFixed: a.AdvanceFixed, SlotID: a.SlotID, SlotUnits: a.SlotUnits}
	for _, l := range a.Lines {
		d.Lines = append(d.Lines, l.OfferLineInput)
	}
	current, err := makeAgreement(ctx, tx, shop, d)
	if errors.Is(err, inventory.ErrCapacity) {
		return "", err
	}
	if err != nil {
		return "", ErrStale
	}
	current.RequestedDate = a.RequestedDate
	oldRaw, _ := json.Marshal(a)
	newRaw, _ := json.Marshal(current)
	if !bytes.Equal(oldRaw, newRaw) && !reflect.DeepEqual(a, current) {
		return "", ErrStale
	}
	// A draft/tester has no real order in a live storefront, same as direct checkout.
	tester, err := bot.IsTester(ctx, tx, org, st, session.Telegram)
	if err != nil {
		return "", err
	}
	if tester {
		return "", ErrOffers
	}
	b, err := customer.EnsureBuyer(ctx, tx, org, st, session)
	if err != nil {
		return "", err
	}
	n, err := dbsql.New(tx).CountBuyerHolds(ctx, dbsql.CountBuyerHoldsParams{OrganizationID: org, StoreID: st, ActorID: b.UserID})
	if err != nil {
		return "", err
	}
	if n >= 10 {
		return "", ErrInvalid
	}
	err = plan.Authorize(ctx, tx, org, st, plan.Check{Action: plan.PlaceOrder})
	var full *plan.Refusal
	if errors.As(err, &full) {
		// The buyer sees neither the plan nor its limit.
		return "", ErrUnavailable
	}
	if err != nil {
		return "", err
	}
	key := fmt.Sprintf("quote/%s/%d", id, version)
	hash := sha256.Sum256([]byte(key))
	stock, err := inventory.AuthorizeBuyer(ctx, tx, b.UserID, org, st, a.Warehouse)
	if err != nil {
		return "", err
	}
	var reserves []inventory.ReservationLine
	var items []orders.QuoteItem
	for i, l := range a.Lines {
		if l.Variant != "" {
			qty := strconv.Itoa(l.Quantity)
			if l.Track {
				reserves = append(reserves, inventory.ReservationLine{Key: fmt.Sprintf("%s/%d", key, i), Warehouse: a.Warehouse, Variant: l.Variant, Quantity: qty})
			}
			items = append(items, orders.QuoteItem{Variant: l.Variant, Unit: l.Unit, Quantity: qty, Price: l.UnitPrice, Gross: l.UnitPrice * int64(l.Quantity), Discount: l.Discount, N: i + 1})
		}
	}
	// Order expiry belongs to individual payment, never to the offer's validity.
	ttl := time.Duration(a.Deadlines.IndividualPayment) * time.Minute
	if a.Timing == policy.Receipt {
		ttl = time.Duration(a.Deadlines.CashHold) * time.Minute
	}
	var hold string
	var slot *inventory.SlotRequest
	if a.SlotID != "" {
		slot = &inventory.SlotRequest{ID: a.SlotID, Units: a.SlotUnits}
	}
	if len(reserves) > 0 {
		hold, err = stock.ReserveWithTTL(ctx, reserves, slot, ttl)
	} else if slot != nil {
		hold, err = inventory.HoldScheduledQuote(ctx, tx, b.UserID, org, st, hash[:], ttl, *slot)
	} else {
		hold, err = inventory.HoldOrder(ctx, tx, b.UserID, org, st, hash[:], ttl)
	}
	if err != nil {
		return "", err
	}
	method, err := getMethod(ctx, tx, org, st, a.Method, a.Timing)
	if err != nil || method.Version != a.MethodVersion {
		return "", ErrStale
	}
	deadlines, _ := json.Marshal(a.Deadlines)
	snapshot, err := method.Snapshot(payment.Agreement{Option: key, Policy: a.PolicyVersion, Timing: a.Timing, Deadlines: deadlines})
	if err != nil {
		return "", err
	}
	contact := strings.TrimSpace(session.Name)
	if contact == "" {
		contact = "Telegram"
	}
	if a.Phone != "" {
		contact = a.Phone
	}
	var pickup []byte
	var phone string
	if a.Fulfillment == policy.Pickup {
		pickup, _ = json.Marshal(map[string]string{"address": a.Address, "hours": a.ReadyAt.In(time.FixedZone("Asia/Tashkent", 5*60*60)).Format("02.01.2006 15:04")})
	} else {
		phone = a.Phone
	}
	order, err := orders.Place(ctx, tx, org, st, orders.Order{Actor: b.UserID, Key: key, Hash: hash[:], Contact: contact, Currency: a.Currency, Total: a.Total, Advance: a.Due, Reservation: hold, Source: "quote", PolicyVersion: a.SettingsVersion, PricingRevision: key, Branch: stock.Branch(), Reason: "buyer_quote_accepted", PaymentMethod: a.Method, PaymentSnapshot: snapshot, PickupPoint: pickup, Phone: phone, Delivery: a.Delivery, Address: &a.Address})
	if err != nil {
		return "", err
	}
	if err = orders.AddQuoteItems(ctx, tx, org, st, order, items); err != nil {
		return "", err
	}
	if err = customer.Record(ctx, tx, org, st, order, b.CustomerID, "quote", contact, a.Address, nil); err != nil {
		return "", err
	}
	if err = chat.LinkQuoteInquiry(ctx, tx, org, st, session.Telegram, o.InquiryID, order); err != nil {
		return "", err
	}
	_, err = tx.Exec(ctx, `UPDATE tezroq.quotes SET status='accepted',order_id=$4 WHERE organization_id=$1 AND store_id=$2 AND id=$3`, org, st, id, order)
	return order, err
}

// SellerOffer reads the same buyer-bound agreement for an authorized seller.
func (s Service) SellerOffer(ctx context.Context, tx pgx.Tx, inquiry string) (*BuyerOffer, error) {
	if err := store.Scope(ctx, tx, s.Actor, s.Organization, s.Store); err != nil {
		return nil, err
	}
	shop, err := quoteShop(ctx, tx, s.Organization, s.Store)
	if err != nil {
		return nil, err
	}
	if err = s.scope(ctx, tx, access.OrderRead, shop.Warehouse); err != nil {
		return nil, err
	}
	m, err := access.Load(ctx, tx, s.Organization, s.Store, s.Actor)
	if err != nil {
		return nil, err
	}
	if !m.Allows(access.ChatRead) {
		return nil, ErrDenied
	}
	var telegram string
	err = tx.QueryRow(ctx, `SELECT telegram_id FROM tezroq.chat_messages WHERE organization_id=$1 AND store_id=$2 AND id::text=$3 AND inquiry_key IS NOT NULL`, s.Organization, s.Store, inquiry).Scan(&telegram)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	out, err := scanOffer(tx.QueryRow(ctx, buyerOfferSQL+` AND q.inquiry_id::text=$4`, s.Organization, s.Store, telegram, inquiry))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &out, err
}

// RejectBuyer refuses only the shown unaccepted version. It never cancels an order.
func RejectBuyer(ctx context.Context, tx pgx.Tx, shop store.Shop, session login.Buyer, id string, version int) error {
	o, err := BuyerOfferAt(ctx, tx, shop, session, id, true)
	if err != nil {
		return err
	}
	if o.Version != version || o.OrderID != nil {
		return ErrStale
	}
	if o.Status == "rejected" {
		return nil
	}
	if o.Status != "quoted" {
		return ErrStale
	}
	_, err = tx.Exec(ctx, `UPDATE tezroq.quotes SET status='rejected' WHERE organization_id=$1 AND store_id=$2 AND id=$3`, shop.OrganizationID, shop.StoreID, id)
	if err != nil {
		return err
	}
	return outbox.Publish(ctx, tx, shop.OrganizationID, shop.StoreID, "chat.updated.v1", "")
}
