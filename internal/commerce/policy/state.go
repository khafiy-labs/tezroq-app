package policy

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Sections that the menu can hide. Money, orders, products and customers
// always stay there.
const (
	sectionInventory    = "inventory"
	sectionReservations = "reservations"
	sectionMessages     = "messages"
	sectionDelivery     = "delivery"
)

var sections = []string{sectionInventory, sectionReservations, sectionMessages, sectionDelivery}

type section struct {
	Key    string `json:"key"`
	Hidden bool   `json:"hidden"`
	// New reports whether the sales terms allow new work here. It is null for
	// a section that is a part of every sale.
	New *bool `json:"new_work"`
	// Open counts the work that is not finished.
	Open int64 `json:"open"`
}

type stateView struct {
	Version int64   `json:"version"`
	State   string  `json:"state"`
	Path    string  `json:"path"`
	Accepts accepts `json:"accepts"`
	// Questions says why the store takes no new question.
	Questions Questions `json:"questions"`
	Steps     []step    `json:"steps"`
	// Missing has the steps that each state still needs.
	Missing map[string][]string `json:"missing"`
	// Unchecked has the conditions that the platform cannot check yet.
	Unchecked []string               `json:"unchecked"`
	Work      dbsql.CountOpenWorkRow `json:"open_work"`
	Sections  []section              `json:"sections"`
}

func registerState(router chi.Router, h store.Handler, slots api.Limiter, chat, domains bool) {
	for _, route := range []struct {
		method, path string
		action       access.Action
	}{
		{"GET", "", access.StoreRead}, {"POST", "", access.StoreSalesManage}, {"PUT", "/sections", access.StoreSettingsUpdate},
	} {
		router.MethodFunc(route.method, "/api/v1/stores/{store_id}/sales-state"+route.path, slots.Wrap("policy", "", func(w http.ResponseWriter, r *http.Request) {
			h.SellerStatus(w, r, route.method != http.MethodGet, http.StatusOK, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
				ctx := r.Context()
				if s.StoreID != chi.URLParam(r, "store_id") {
					return nil, api.NewProblem(r, "policy", http.StatusNotFound, "")
				}
				if err := store.Active(ctx, tx, user, s, route.action); err != nil {
					return nil, err
				}
				e := stateEditor{editor{r: r, tx: tx, org: s.OrganizationID, shop: s.StoreID, user: user}, chat, h.Bot != 0, domains}
				if route.method == http.MethodGet {
					return e.view(ctx)
				}
				var c struct {
					Expected *int64    `json:"expected_version"`
					State    string    `json:"state"`
					Hidden   *[]string `json:"hidden"`
				}
				d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
				d.DisallowUnknownFields()
				if d.Decode(&c) != nil || d.Decode(new(any)) != io.EOF {
					return nil, api.NewProblem(r, "policy", http.StatusBadRequest, "INVALID_JSON")
				}
				if route.path != "" {
					if c.Hidden == nil || c.Expected != nil || c.State != "" {
						return nil, e.invalid("hidden")
					}
					return e.hide(ctx, *c.Hidden)
				}
				if c.Expected == nil {
					return nil, e.invalid("expected_version")
				}
				if c.Hidden != nil {
					return nil, e.invalid("hidden")
				}
				return e.change(ctx, *c.Expected, c.State)
			})
		}))
	}
}

type stateEditor struct {
	editor
	chat, shared, domains bool
}

func (e stateEditor) launch(ctx context.Context, sales store.Sales) (launch, error) {
	l := launch{sales: sales, chat: e.chat, shared: e.shared, domains: e.domains}
	q := dbsql.New(e.tx)
	var err error
	if l.GetLaunchFactsRow, err = q.GetLaunchFacts(ctx, dbsql.GetLaunchFactsParams{OrganizationID: e.org, StoreID: e.shop}); err != nil {
		return l, err
	}
	if l.hasProduct, err = q.HasOffer(ctx, dbsql.HasOfferParams{OrganizationID: e.org, StoreID: e.shop}); err != nil {
		return l, err
	}
	if l.active, l.latest, err = load(ctx, e.tx, e.org, e.shop); err != nil {
		return l, err
	}
	if l.Opening && !sales.Quote() {
		l.inStock, err = q.HasAvailableOpeningOffer(ctx, dbsql.HasAvailableOpeningOfferParams{OrganizationID: e.org, StoreID: e.shop})
		if err != nil {
			return l, err
		}
	}
	methods, known, err := e.facts(ctx)
	if err != nil {
		return l, err
	}
	l.methods, l.delivers = methods, known.delivers
	for _, p := range []*Policy{&l.active, &l.latest} {
		if p.Version > 0 {
			p.Issues = p.Terms.issues(methods, known)
		}
	}
	return l, nil
}

func (e stateEditor) view(ctx context.Context) (any, error) {
	sales, err := store.LoadSales(ctx, e.tx, e.org, e.shop)
	if err != nil {
		return nil, err
	}
	l, err := e.launch(ctx, sales)
	if err != nil {
		return nil, err
	}
	q := dbsql.New(e.tx)
	work, err := q.CountOpenWork(ctx, dbsql.CountOpenWorkParams{OrganizationID: e.org, StoreID: e.shop})
	if err != nil {
		return nil, err
	}
	hidden, err := q.GetHiddenSections(ctx, dbsql.GetHiddenSectionsParams{OrganizationID: e.org, StoreID: e.shop})
	if err != nil {
		return nil, err
	}
	out := stateView{Version: sales.Version, State: sales.State, Path: sales.Path, Accepts: l.accepts(), Questions: l.questions(), Steps: l.steps(), Work: work, Missing: map[string][]string{}, Unchecked: unchecked}
	for _, state := range []string{store.InquiriesOnly, store.Live} {
		out.Missing[state] = missing(out.Steps, state)
	}
	asks, delivers := (sales.Consultation || sales.Quote() || sales.State == store.InquiriesOnly) && l.chat, l.delivers && l.active.Offers(Delivery)
	if sales.State == store.Draft && l.active.Version == 0 {
		// The terms of a new store are not active yet, so nothing is on.
		asks = false
	}
	for _, key := range sections {
		s := section{Key: key, Hidden: slices.Contains(hidden, key)}
		switch key {
		case sectionMessages:
			s.New, s.Open = &asks, work.Questions
		case sectionDelivery:
			s.New, s.Open = &delivers, work.Deliveries
		}
		out.Sections = append(out.Sections, s)
	}
	return out, nil
}

// change saves the decision of the owner. A pause needs no readiness, and
// nobody returns to the draft.
func (e stateEditor) change(ctx context.Context, expected int64, state string) (any, error) {
	if !slices.Contains([]string{store.InquiriesOnly, store.Live, store.Paused}, state) {
		return nil, e.invalid("state")
	}
	now, err := store.LockSales(ctx, e.tx, e.org, e.shop)
	if err != nil {
		return nil, err
	}
	// A repeated request after a lost answer changes nothing.
	if now.State == state {
		return e.view(ctx)
	}
	stale := api.NewProblem(e.r, "policy", http.StatusConflict, "STALE_STATE")
	if now.Version != expected {
		return nil, stale
	}
	if state == store.Paused {
		if now.State == store.Draft {
			return nil, e.invalid("state")
		}
	} else {
		l, err := e.launch(ctx, now)
		if err != nil {
			return nil, err
		}
		if l.Opening && state != store.Live {
			return nil, api.NewProblem(e.r, "policy", http.StatusUnprocessableEntity, "STORE_NOT_READY")
		}
		if lacks := missing(l.steps(), state); len(lacks) > 0 {
			p := api.NewProblem(e.r, "policy", http.StatusUnprocessableEntity, "STORE_NOT_READY")
			for _, key := range lacks {
				p.Fields = append(p.Fields, map[string]string{"path": key})
			}
			return nil, p
		}
	}
	saved, err := store.SetState(ctx, e.tx, e.org, e.shop, e.user, state, now)
	if err != nil {
		return nil, err
	}
	if !saved {
		return nil, stale
	}
	// The questions that now come need their section.
	if state == store.InquiriesOnly {
		if err = dbsql.New(e.tx).ShowSection(ctx, dbsql.ShowSectionParams{OrganizationID: e.org, StoreID: e.shop, Section: sectionMessages}); err != nil {
			return nil, err
		}
	}
	return e.view(ctx)
}

func (e stateEditor) hide(ctx context.Context, hidden []string) (any, error) {
	for i, key := range hidden {
		if !slices.Contains(sections, key) || slices.Contains(hidden[:i], key) {
			return nil, e.invalid("hidden")
		}
	}
	if err := dbsql.New(e.tx).SaveHiddenSections(ctx, dbsql.SaveHiddenSectionsParams{OrganizationID: e.org, StoreID: e.shop, Hidden: append([]string{}, hidden...)}); err != nil {
		return nil, err
	}
	return e.view(ctx)
}

// StartSections hides the sections that the first terms of a new store do not
// use. The owner can show them at any time.
func StartSections(ctx context.Context, tx pgx.Tx, org, shop string) error {
	_, latest, err := load(ctx, tx, org, shop)
	if err != nil {
		return err
	}
	hidden := []string{}
	if !latest.Terms.Consultation {
		hidden = append(hidden, sectionMessages)
	}
	if !latest.Terms.Delivery {
		hidden = append(hidden, sectionDelivery)
	}
	return dbsql.New(tx).SaveHiddenSections(ctx, dbsql.SaveHiddenSectionsParams{OrganizationID: org, StoreID: shop, Hidden: hidden})
}
