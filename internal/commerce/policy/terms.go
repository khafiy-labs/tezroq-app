// Package policy keeps the versions of the sales terms of a store: the path of
// an order, the ways to receive it and the payment rules.
package policy

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
)

// Paths of an order. A quote starts with a request of the buyer.
const (
	Direct = "direct"
	Quote  = "quote"
)

// Ways to receive an order.
const (
	Pickup   = "pickup"
	Delivery = "delivery"
)

// Times when the buyer pays.
const (
	Receipt = "receipt"
	Advance = "advance"
	Full    = "full"
)

const maxRules = 20

// Terms can be incomplete in a draft. An empty Path is not selected yet.
type Terms struct {
	Path         string     `json:"path"`
	Consultation bool       `json:"consultation"`
	Pickup       bool       `json:"pickup"`
	Delivery     bool       `json:"delivery"`
	Payments     []Rule     `json:"payments"`
	Deadlines    *Deadlines `json:"deadlines,omitempty"`
}

// Rule is when a payment method takes money for these ways to receive an order.
type Rule struct {
	Method string `json:"method"`
	Timing string `json:"timing"`
	// An advance has one of Percent and Minor.
	Percent      *int64   `json:"percent"`
	Minor        *int64   `json:"amount_minor,string"`
	Fulfillments []string `json:"fulfillments"`
}

// Due is the payment that the rule asks for before the order goes on.
func (r Rule) Due(total int64) int64 {
	switch {
	case r.Timing == Full:
		return total
	case r.Timing != Advance:
		return 0
	case r.Percent != nil:
		// Half up, like pricing. The two parts keep a large total in range.
		return total/100**r.Percent + (total%100**r.Percent+50)/100
	case r.Minor != nil:
		return min(*r.Minor, total)
	}
	return total
}

// Issue is why a draft cannot be active. Path names the wrong part of the terms.
type Issue struct {
	Code string `json:"code"`
	Path string `json:"path"`
}

// Policy is one version. Version zero has no terms: the store never activated any.
type Policy struct {
	Version   int64      `json:"version"`
	Terms     Terms      `json:"terms"`
	Issues    []Issue    `json:"issues"`
	Created   time.Time  `json:"created_at"`
	Activated *time.Time `json:"activated_at"`
}

// Offers reports whether the store gives orders this way. Delivery also needs
// rates, which the caller checks.
func (p Policy) Offers(fulfillment string) bool {
	return p.Version == 0 || fulfillment == Pickup && p.Terms.Pickup || fulfillment == Delivery && p.Terms.Delivery
}

// invalid returns the path of the first value that no draft can have.
func (t *Terms) invalid() string {
	if t.Deadlines != nil && !t.Deadlines.Valid() {
		return "terms.deadlines"
	}
	if t.Path != "" && t.Path != Direct && t.Path != Quote {
		return "terms.path"
	}
	if len(t.Payments) > maxRules {
		return "terms.payments"
	}
	if t.Payments == nil {
		t.Payments = []Rule{}
	}
	for i := range t.Payments {
		r, path := &t.Payments[i], fmt.Sprintf("terms.payments[%d].", i)
		if !payment.Known(r.Method) {
			return path + "method"
		}
		if !slices.Contains([]string{Receipt, Advance, Full}, r.Timing) {
			return path + "timing"
		}
		if r.Fulfillments == nil {
			r.Fulfillments = []string{}
		}
		for j, f := range r.Fulfillments {
			if f != Pickup && f != Delivery || slices.Contains(r.Fulfillments[:j], f) {
				return path + "fulfillments"
			}
		}
	}
	return ""
}

// facts are the parts of the store that the terms need.
type facts struct {
	// delivers means delivery rates, and point means a pickup address with hours.
	delivers, point bool
	// unpriced means that buyers see a product without a price.
	unpriced bool
	rate     deliveryRate
}

// issues compares the terms with what the store can do now. The order of a
// quote gets its delivery and payment later, so a quote store can omit them.
func (t Terms) issues(methods []payment.Method, has facts) []Issue {
	out := []Issue{}
	add := func(code, path string) { out = append(out, Issue{code, "terms." + path}) }
	switch {
	case t.Path == "":
		add("PATH_REQUIRED", "path")
	case t.Path == Quote && !t.Consultation:
		add("CONSULTATION_REQUIRED", "consultation")
	case t.Path == Direct && has.unpriced:
		add("PRICE_REQUIRED", "path")
	}
	if !t.Pickup && !t.Delivery && t.Path != Quote {
		add("FULFILLMENT_REQUIRED", "pickup")
	}
	if t.Pickup && !has.point {
		add("PICKUP_POINT_REQUIRED", "pickup")
	}
	if t.Delivery && !has.delivers {
		add("DELIVERY_RATES_REQUIRED", "delivery")
	}
	used := map[string]bool{}
	for i, r := range t.Payments {
		path := fmt.Sprintf("payments[%d].", i)
		m := methods[slices.IndexFunc(methods, func(m payment.Method) bool { return m.Name == r.Method })]
		if m.Issue != "" {
			add(m.Issue, path+"method")
		}
		if r.Timing == Receipt && !m.OnReceipt || r.Timing != Receipt && !m.Prepaid {
			add("TIMING_NOT_SUPPORTED", path+"timing")
		}
		percent := r.Percent != nil && *r.Percent >= 1 && *r.Percent <= 99 && r.Minor == nil
		amount := r.Minor != nil && *r.Minor > 0 && r.Percent == nil
		if r.Timing == Advance && !percent && !amount || r.Timing != Advance && (r.Percent != nil || r.Minor != nil) {
			add("INVALID_ADVANCE", path+"percent")
		}
		if len(r.Fulfillments) == 0 {
			add("FULFILLMENT_REQUIRED", path+"fulfillments")
		}
		for _, f := range r.Fulfillments {
			if used[r.Method+f] {
				add("DUPLICATE_RULE", path+"fulfillments")
			}
			used[r.Method+f], used[f] = true, true
		}
	}
	if t.Path != Quote {
		if t.Pickup && !used[Pickup] {
			add("PAYMENT_REQUIRED", "pickup")
		}
		if t.Delivery && !used[Delivery] {
			add("PAYMENT_REQUIRED", "delivery")
		}
	}
	return out
}

// load returns the active policy and the latest version. The transaction
// already has the tenant context of the store.
func load(ctx context.Context, tx pgx.Tx, org, shop string) (active, latest Policy, err error) {
	rows, err := dbsql.New(tx).ListSalesPolicies(ctx, dbsql.ListSalesPoliciesParams{OrganizationID: org, StoreID: shop})
	if err != nil {
		return active, latest, err
	}
	for i, row := range rows {
		p := Policy{Version: row.Version, Created: row.CreatedAt, Activated: row.ActivatedAt}
		if err = json.Unmarshal(row.Terms, &p.Terms); err != nil {
			return active, latest, err
		}
		if i == 0 {
			latest = p
		}
		if p.Activated != nil {
			active = p
		}
	}
	return active, latest, nil
}

// Active returns the policy that the checkout must follow now.
func Active(ctx context.Context, tx pgx.Tx, org, shop string) (Policy, error) {
	active, _, err := load(ctx, tx, org, shop)
	return active, err
}

// OptionID is a UUID (version 5) in the namespace of the store. The ID of an
// option in another store therefore never matches.
func OptionID(shop, kind, key string) string {
	space, _ := hex.DecodeString(strings.ReplaceAll(shop, "-", ""))
	sum := sha1.Sum(append(space, kind+"/"+key...))
	id := sum[:16]
	id[6], id[8] = id[6]&0x0f|0x50, id[8]&0x3f|0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", id[:4], id[4:6], id[6:8], id[8:10], id[10:])
}
