package cart

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
)

var (
	errPaymentOption     = errors.New("payment option is not available")
	errFulfillmentOption = errors.New("fulfillment option is not available")
	// errOfferChanged means that the policy or a method changed after the
	// preview.
	errOfferChanged = errors.New("sales terms changed")
	errQuotePath    = errors.New("the store sells by a quote")
)

// offer is what a store lets a buyer select now.
type offer struct {
	scope   Scope
	policy  policy.Policy
	methods []payment.Method
	rates   DeliveryRates
	// delivers is false without rates. The fee is then unknown, and a zero fee
	// would promise free delivery.
	delivers bool
	pickup   pickupPoint
}

// pickupPoint is where and when the buyer takes the order. A store that did not
// save it has empty texts.
type pickupPoint struct {
	Address string `json:"address"`
	Hours   string `json:"hours"`
}

// fulfillmentOption is one way to receive an order.
type fulfillmentOption struct {
	ID   string `json:"option_id"`
	Type string `json:"type"`
	Name string `json:"name"`
	// Price is null when the zone decides it.
	Price    *int64     `json:"price_minor,string"`
	Currency string     `json:"currency"`
	Required []string   `json:"required_fields"`
	Expires  *time.Time `json:"expires_at"`
	FreeFrom int64      `json:"free_from_minor,string"`
	Zones    []zoneFee  `json:"zones"`
	// Point is null for a delivery.
	Point *pickupPoint `json:"pickup_point"`
}

type zoneFee struct {
	Zone string `json:"zone"`
	Fee  int64  `json:"fee_minor,string"`
}

// paymentOption is one way to pay for this order. Price is an extra fee.
type paymentOption struct {
	ID       string     `json:"option_id"`
	Type     string     `json:"type"`
	Name     string     `json:"name"`
	Price    int64      `json:"price_minor,string"`
	Currency string     `json:"currency"`
	Required []string   `json:"required_fields"`
	Expires  *time.Time `json:"expires_at"`
	// Due is the payment that the seller needs before the order goes on.
	Due         int64            `json:"due_minor,string"`
	Instruction string           `json:"instruction"`
	Details     *payment.Details `json:"details"`
	method      payment.Method
	timing      string
}

var optionNames = map[string]string{
	policy.Pickup: "Olib ketish", policy.Delivery: "Yetkazish",
	payment.Cash: "Naqd pul", payment.Transfer: "Karta yoki hisobga o‘tkazma", payment.Click: "CLICK",
}

// loadOffer reads the active policy and the payment methods. The transaction
// already has the tenant context of the store.
func loadOffer(ctx context.Context, t pgx.Tx, scope Scope, settings dbsql.GetCheckoutStoreRow) (offer, error) {
	o := offer{scope: scope, delivers: settings.Delivers, pickup: pickupPoint{settings.PickupAddress, settings.PickupHours}}
	o.rates = decodeDeliveryRates(settings.DeliveryRates)
	o.delivers = o.rates.known
	var err error
	if o.policy, err = policy.Active(ctx, t, scope.OrganizationID, scope.StoreID); err != nil {
		return o, err
	}
	o.methods, err = payment.Methods(ctx, t, scope.OrganizationID, scope.StoreID)
	return o, err
}

func (o offer) path() string {
	if o.policy.Version == 0 {
		return policy.Direct
	}
	return o.policy.Terms.Path
}

func (o offer) fulfillments() []fulfillmentOption {
	out := []fulfillmentOption{}
	add := func(kind string, price *int64, required ...string) {
		out = append(out, fulfillmentOption{ID: policy.OptionID(o.scope.StoreID, "fulfillment", kind), Type: kind, Name: optionNames[kind],
			Price: price, Currency: o.scope.Currency, Required: append([]string{}, required...), Zones: []zoneFee{}})
	}
	if o.policy.Offers(policy.Pickup) {
		add(policy.Pickup, new(int64))
		out[0].Point = &o.pickup
	}
	if !o.delivers || !o.policy.Offers(policy.Delivery) {
		return out
	}
	if o.rates.Zones == nil {
		add(policy.Delivery, &o.rates.Flat, "phone", "address")
	} else {
		add(policy.Delivery, nil, "phone", "address", "zone")
	}
	d := &out[len(out)-1]
	d.FreeFrom = o.rates.FreeFrom
	for zone, fee := range o.rates.Zones {
		d.Zones = append(d.Zones, zoneFee{zone, fee})
	}
	slices.SortFunc(d.Zones, func(a, b zoneFee) int { return strings.Compare(a.Zone, b.Zone) })
	return out
}

// way is how the details of the request say that the order is received.
func (r CheckoutRequest) way() string {
	if r.Delivery != nil {
		return policy.Delivery
	}
	return policy.Pickup
}

// fulfillment returns the option of the request. It fails when the store does
// not offer it or when the delivery details do not belong to it.
func (o offer) fulfillment(r CheckoutRequest) (fulfillmentOption, error) {
	for _, f := range o.fulfillments() {
		if r.FulfillmentOption == "" && f.Type == r.way() {
			return f, nil
		}
		if r.FulfillmentOption != "" && f.ID == r.FulfillmentOption {
			if f.Type != r.way() {
				return f, ErrDelivery
			}
			return f, nil
		}
	}
	return fulfillmentOption{}, errFulfillmentOption
}

// payments lists the ready methods for an order that is received this way.
func (o offer) payments(way string, e pricing.Estimate) []paymentOption {
	out := []paymentOption{}
	add := func(m payment.Method, timing string, due int64) {
		// Nothing shows that a prepaid method will pay later, so without an
		// advance the whole total is due.
		if !m.OnReceipt && due == 0 {
			timing, due = policy.Full, e.Total
		}
		if m.Issue != "" || !m.OnReceipt && due == 0 {
			return
		}
		key := m.Name
		if m.Connection != "" {
			key = m.Connection
		}
		out = append(out, paymentOption{ID: policy.OptionID(o.scope.StoreID, "payment", key), Type: m.Name, Name: optionNames[m.Name], Currency: o.scope.Currency,
			Required: []string{}, Due: due, Instruction: m.Instruction, Details: m.Details, method: m, timing: timing})
	}
	for _, m := range o.methods {
		if o.policy.Version == 0 {
			timing := policy.Receipt
			if e.Advance > 0 {
				timing = policy.Advance
			}
			add(m, timing, e.Advance)
		}
		for _, rule := range o.policy.Terms.Payments {
			if rule.Method == m.Name && slices.Contains(rule.Fulfillments, way) {
				add(m, rule.Timing, rule.Due(e.Total))
			}
		}
	}
	return out
}

// revision identifies everything that the preview showed. The part before the
// dot is the price. The part after it is the policy, the way to receive the
// order with its pickup point, and the payment terms.
func (o offer) revision(way string, e pricing.Estimate, options []paymentOption) string {
	terms := []any{o.policy.Version, way}
	if way == policy.Pickup {
		terms = append(terms, o.pickup)
	}
	for _, p := range options {
		terms = append(terms, p.ID, p.method.Version, p.timing, p.Due)
	}
	// Numbers and strings always encode.
	data, _ := json.Marshal(terms)
	sum := sha256.Sum256(data)
	return e.Version + "." + hex.EncodeToString(sum[:16])
}

// choose checks both options against the current offer. It returns nil when
// staff selected no payment.
func (o offer) choose(r CheckoutRequest, e pricing.Estimate) (*paymentOption, error) {
	if r.buyer && o.path() == policy.Quote {
		return nil, errQuotePath
	}
	if r.buyer || r.FulfillmentOption != "" {
		if _, err := o.fulfillment(r); err != nil {
			return nil, err
		}
	}
	options := o.payments(r.way(), e)
	i := slices.IndexFunc(options, func(p paymentOption) bool { return p.ID == r.PaymentOption })
	if i < 0 && (r.buyer || r.PaymentOption != "") {
		return nil, errPaymentOption
	}
	if o.revision(r.way(), e, options) != r.PricingRevision {
		return nil, errOfferChanged
	}
	if i < 0 {
		return nil, nil
	}
	return &options[i], nil
}
