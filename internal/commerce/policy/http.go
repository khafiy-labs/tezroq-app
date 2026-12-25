package policy

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// change is the body of both writes. An activation has no terms.
type change struct {
	Expected *int64 `json:"expected_version"`
	Terms    *Terms `json:"terms"`
}

// Register mounts the sales policy and the sales state routes of the seller
// panel. chat tells whether buyers can write to the store through a bot.
func Register(router chi.Router, h store.Handler, chat bool, domains ...bool) {
	slots := api.NewLimiter(64)
	registerState(router, h, slots, chat, len(domains) > 0 && domains[0])
	registerDeliveryRate(router, h, slots)
	// The original response has a closed Terms schema. Keep it compatible
	// for existing clients; the versioned route includes deadline settings.
	for _, route := range []struct {
		method, path string
		legacy       bool
	}{
		{"GET", "", true}, {"PUT", "/draft", true}, {"POST", "/activate", true},
		{"GET", "/v2", false}, {"PUT", "/v2/draft", false}, {"POST", "/v2/activate", false},
	} {
		router.MethodFunc(route.method, "/api/v1/stores/{store_id}/sales-policy"+route.path, slots.Wrap("policy", "", func(w http.ResponseWriter, r *http.Request) {
			write := route.method != http.MethodGet
			h.SellerStatus(w, r, write, http.StatusOK, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
				ctx := r.Context()
				if s.StoreID != chi.URLParam(r, "store_id") {
					return nil, api.NewProblem(r, "policy", http.StatusNotFound, "")
				}
				action := access.StoreRead
				if write {
					action = access.StoreSettingsUpdate
				}
				if err := store.Active(ctx, tx, user, s, action); err != nil {
					return nil, err
				}
				e := editor{r: r, tx: tx, org: s.OrganizationID, shop: s.StoreID, user: user, legacy: route.legacy}
				if !write {
					return e.view(ctx)
				}
				var c change
				d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16))
				d.DisallowUnknownFields()
				if d.Decode(&c) != nil || d.Decode(new(any)) != io.EOF {
					return nil, api.NewProblem(r, "policy", http.StatusBadRequest, "INVALID_JSON")
				}
				if c.Expected == nil {
					return nil, e.invalid("expected_version")
				}
				if (c.Terms == nil) != (route.method == http.MethodPost) {
					return nil, e.invalid("terms")
				}
				if c.Terms != nil {
					if route.legacy && c.Terms.Deadlines != nil {
						return nil, e.invalid("terms.deadlines")
					}
					return e.save(ctx, *c.Expected, *c.Terms)
				}
				return e.activate(ctx, *c.Expected)
			})
		}))
	}
}

type editor struct {
	r               *http.Request
	tx              pgx.Tx
	org, shop, user string
	legacy          bool
}

func (e editor) invalid(path string) error {
	p := api.NewProblem(e.r, "policy", http.StatusUnprocessableEntity, "INVALID_FIELD")
	p.Fields = []any{map[string]string{"path": path}}
	return p
}

func (e editor) stale() error {
	return api.NewProblem(e.r, "policy", http.StatusConflict, "STALE_CONFIG")
}

// choices is what the terms can use now.
type choices struct {
	Delivery bool          `json:"delivery"`
	Rate     *deliveryRate `json:"delivery_rate,omitempty"`
	Payments []choice      `json:"payments"`
}

type choice struct {
	Method    string `json:"method"`
	OnReceipt bool   `json:"on_receipt"`
	Prepaid   bool   `json:"prepaid"`
	// Issue is why the method cannot take money yet.
	Issue string `json:"issue"`
}

// check sets the current issues of each policy.
func (e editor) check(ctx context.Context, policies ...*Policy) (choices, error) {
	var out choices
	methods, has, err := e.facts(ctx)
	if err != nil {
		return out, err
	}
	for _, m := range methods {
		out.Payments = append(out.Payments, choice{m.Name, m.OnReceipt, m.Prepaid, m.Issue})
	}
	out.Delivery = has.delivers
	if !e.legacy {
		out.Rate = &has.rate
	}
	for _, p := range policies {
		p.Issues = p.Terms.issues(methods, has)
	}
	return out, nil
}

func (e editor) facts(ctx context.Context) ([]payment.Method, facts, error) {
	methods, err := payment.Methods(ctx, e.tx, e.org, e.shop)
	if err != nil {
		return nil, facts{}, err
	}
	q := dbsql.New(e.tx)
	settings, err := q.GetCheckoutStore(ctx, dbsql.GetCheckoutStoreParams{OrganizationID: e.org, ID: e.shop})
	if err != nil {
		return nil, facts{}, err
	}
	unpriced, err := q.LacksPrice(ctx, dbsql.LacksPriceParams{OrganizationID: e.org, StoreID: e.shop})
	return methods, facts{delivers: DeliveryRatesAvailable(settings.DeliveryRates), point: settings.PickupAddress != "" && settings.PickupHours != "", unpriced: unpriced, rate: readDeliveryRate(settings.DeliveryRates)}, err
}

// An accepted order keeps its terms; only still-open, not expired offers
// prevent changing the sales path. LockSales serializes the activation with quotes.
type openOffer struct {
	ID    string    `json:"id"`
	Until time.Time `json:"valid_until"`
}

func (e editor) openOffers(ctx context.Context) ([]openOffer, error) {
	rows, err := dbsql.New(e.tx).ListActivePriceOffers(ctx, dbsql.ListActivePriceOffersParams{OrganizationID: e.org, StoreID: e.shop})
	if err != nil {
		return nil, err
	}
	out := make([]openOffer, 0, len(rows))
	for _, row := range rows {
		out = append(out, openOffer{ID: row.ID, Until: row.ValidUntil})
	}
	return out, nil
}

// view is the active policy and the newer draft. Version is the latest one,
// which the next edit must expect.
func (e editor) view(ctx context.Context) (any, error) {
	active, latest, err := load(ctx, e.tx, e.org, e.shop)
	if err != nil {
		return nil, err
	}
	can, err := e.check(ctx, &active, &latest)
	if err != nil {
		return nil, err
	}
	out := struct {
		Version    int64       `json:"version"`
		Active     *Policy     `json:"active"`
		Draft      *Policy     `json:"draft"`
		Choices    choices     `json:"choices"`
		OpenOffers []openOffer `json:"open_offers"`
	}{Version: latest.Version, Choices: can}
	if active.Version > 0 {
		out.Active = &active
		if active.Terms.Path == Quote {
			out.OpenOffers, err = e.openOffers(ctx)
			if err != nil {
				return nil, err
			}
		}
	}
	if latest.Version > active.Version {
		out.Draft = &latest
	}
	if e.legacy {
		// Only the response copies are stripped. A legacy save without
		// deadlines still preserves the existing immutable configuration.
		active.Terms.Deadlines = nil
		latest.Terms.Deadlines = nil
	}
	return out, nil
}

// Start saves the first terms of a new store. It activates terms without an
// issue and keeps the policy that the store already has.
func Start(ctx context.Context, tx pgx.Tx, org, shop, user string, t Terms) error {
	_, latest, err := load(ctx, tx, org, shop)
	if err != nil || latest.Version > 0 {
		return err
	}
	if t.Deadlines == nil {
		d := DefaultDeadlines()
		t.Deadlines = &d
	}
	if t.Payments == nil {
		t.Payments = []Rule{}
	}
	terms, err := json.Marshal(t)
	if err != nil {
		return err
	}
	q := dbsql.New(tx)
	if _, err = q.AddSalesPolicy(ctx, dbsql.AddSalesPolicyParams{OrganizationID: org, StoreID: shop, Version: 1, Terms: terms, ActorID: user}); err != nil {
		return err
	}
	p := Policy{Terms: t}
	if _, err = (editor{tx: tx, org: org, shop: shop}).check(ctx, &p); err != nil || len(p.Issues) > 0 {
		return err
	}
	_, err = q.ActivateSalesPolicy(ctx, dbsql.ActivateSalesPolicyParams{OrganizationID: org, StoreID: shop, Version: 1})
	return err
}

func (e editor) save(ctx context.Context, expected int64, t Terms) (any, error) {
	if path := t.invalid(); path != "" {
		return nil, e.invalid(path)
	}
	_, latest, err := load(ctx, e.tx, e.org, e.shop)
	if err != nil {
		return nil, err
	}
	if t.Deadlines == nil {
		d := latest.Terms.EffectiveDeadlines()
		t.Deadlines = &d
	}
	if latest.Version != expected {
		return nil, e.stale()
	}
	terms, err := json.Marshal(t)
	if err != nil {
		return nil, err
	}
	added, err := dbsql.New(e.tx).AddSalesPolicy(ctx, dbsql.AddSalesPolicyParams{OrganizationID: e.org, StoreID: e.shop, Version: expected + 1, Terms: terms, ActorID: e.user})
	if err != nil {
		return nil, err
	}
	if added != 1 {
		return nil, e.stale()
	}
	return e.view(ctx)
}

func (e editor) activate(ctx context.Context, expected int64) (any, error) {
	sales, err := store.LockSales(ctx, e.tx, e.org, e.shop)
	if err != nil {
		return nil, err
	}
	active, latest, err := load(ctx, e.tx, e.org, e.shop)
	if err != nil {
		return nil, err
	}
	if latest.Version == 0 || latest.Version != expected {
		return nil, e.stale()
	}
	// A repeated request after a lost answer changes nothing.
	if latest.Activated != nil {
		return e.view(ctx)
	}
	if _, err = e.check(ctx, &latest); err != nil {
		return nil, err
	}
	if len(latest.Issues) > 0 {
		p := api.NewProblem(e.r, "policy", http.StatusUnprocessableEntity, "POLICY_NOT_READY")
		for _, issue := range latest.Issues {
			p.Fields = append(p.Fields, issue)
		}
		return nil, p
	}
	if sales.Quote() && latest.Terms.Path != Quote {
		offers, err := e.openOffers(ctx)
		if err != nil {
			return nil, err
		}
		if len(offers) > 0 {
			return nil, api.NewProblem(e.r, "policy", http.StatusConflict, "ACTIVE_OFFERS")
		}
	}
	changed, err := dbsql.New(e.tx).ActivateSalesPolicy(ctx, dbsql.ActivateSalesPolicyParams{OrganizationID: e.org, StoreID: e.shop, Version: expected})
	if err != nil {
		return nil, err
	}
	if changed != 1 {
		return nil, e.stale()
	}
	if err = store.SetPath(ctx, e.tx, e.org, e.shop, e.user, latest.Terms.Path == Quote, sales); err != nil {
		return nil, err
	}
	// A module that is turned on again returns to the menu.
	for section, on := range map[string]bool{
		sectionMessages: latest.Terms.Consultation && !active.Terms.Consultation,
		sectionDelivery: latest.Terms.Delivery && !active.Terms.Delivery,
	} {
		if !on {
			continue
		}
		if err = dbsql.New(e.tx).ShowSection(ctx, dbsql.ShowSectionParams{OrganizationID: e.org, StoreID: e.shop, Section: section}); err != nil {
			return nil, err
		}
	}
	return e.view(ctx)
}
