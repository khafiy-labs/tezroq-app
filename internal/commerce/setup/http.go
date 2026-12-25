// Package setup keeps the first answers of an owner about a new store, turns
// them into the first sales policy and finds the step of the opening flow.
package setup

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog/starter"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type draft struct {
	Version   int64                `json:"version"`
	Answers   organization.Answers `json:"answers"`
	Completed *time.Time           `json:"completed_at"`
	Launched  *time.Time           `json:"launched_at"`
	// Step is where the owner continues. It is null after the launch.
	Step  *string `json:"step"`
	Steps []step  `json:"steps"`
}

// change is the body of both writes. The finish has no answers and no locale.
type change struct {
	Expected *int64                `json:"expected_version"`
	Answers  *organization.Answers `json:"answers"`
	// Locale is the language of the panel. It gives the names of new starter
	// categories. An older client does not send it.
	Locale string `json:"locale"`
}

// Register mounts the setup routes of the seller panel. addresses reports
// whether each store needs an address of its own.
func Register(router chi.Router, h store.Handler, addresses bool) {
	registerDraft(router, h)
	slots := api.NewLimiter(64)
	for _, route := range []struct{ method, path string }{{"GET", ""}, {"PUT", ""}, {"POST", "/finish"}} {
		router.MethodFunc(route.method, "/api/v1/stores/{store_id}/setup"+route.path, slots.Wrap("setup", "", func(w http.ResponseWriter, r *http.Request) {
			write := route.method != http.MethodGet
			h.SellerStatus(w, r, write, http.StatusOK, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
				ctx := r.Context()
				e := editor{r, tx, s.OrganizationID, s.StoreID, user, addresses}
				if s.StoreID != chi.URLParam(r, "store_id") {
					return nil, e.problem(http.StatusNotFound, "")
				}
				if err := store.Active(ctx, tx, user, s, access.StoreSettingsUpdate); err != nil {
					return nil, err
				}
				if !write {
					return e.view(ctx)
				}
				var c change
				d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
				d.DisallowUnknownFields()
				if d.Decode(&c) != nil || d.Decode(new(any)) != io.EOF {
					return nil, e.problem(http.StatusBadRequest, "INVALID_JSON")
				}
				if c.Expected == nil {
					return nil, e.problem(http.StatusUnprocessableEntity, "INVALID_FIELD", "expected_version")
				}
				if (c.Answers == nil) != (route.method == http.MethodPost) {
					return nil, e.problem(http.StatusUnprocessableEntity, "INVALID_FIELD", "answers")
				}
				if !starter.KnownLocale(c.Locale) || c.Answers == nil && c.Locale != "" {
					return nil, e.problem(http.StatusUnprocessableEntity, "INVALID_FIELD", "locale")
				}
				var err error
				if c.Answers != nil {
					err = e.save(ctx, *c.Expected, *c.Answers, c.Locale)
				} else {
					err = e.finish(ctx, *c.Expected)
				}
				if err != nil {
					return nil, err
				}
				return e.view(ctx)
			})
		}))
	}
}

type editor struct {
	r               *http.Request
	tx              pgx.Tx
	org, shop, user string
	addresses       bool
}

func (e editor) problem(status int, code string, fields ...string) error {
	p := api.NewProblem(e.r, "setup", status, code)
	for _, path := range fields {
		p.Fields = append(p.Fields, map[string]string{"path": path})
	}
	return p
}

func (e editor) load(ctx context.Context) (draft, error) {
	var d draft
	row, err := dbsql.New(e.tx).GetStoreSetup(ctx, dbsql.GetStoreSetupParams{OrganizationID: e.org, StoreID: e.shop})
	if errors.Is(err, pgx.ErrNoRows) {
		return d, e.problem(http.StatusNotFound, "")
	}
	if err != nil {
		return d, err
	}
	d.Version, d.Completed, d.Launched = row.Version, row.CompletedAt, row.LaunchedAt
	if err = json.Unmarshal(row.Answers, &d.Answers); err != nil || d.Completed == nil || d.Launched != nil {
		return d, err
	}
	// The sales policy exists now, and a page of the panel can change its path.
	latest, err := policy.Latest(ctx, e.tx, e.org, e.shop)
	if answer := purchase(latest.Terms); err == nil && answer != "" {
		d.Answers.Purchase = answer
	}
	return d, err
}

// save replaces the answers. After the finish the answers stay complete, and
// a new purchase answer also changes the path of the sales policy. Before the
// launch a new business type also brings its starter categories.
func (e editor) save(ctx context.Context, expected int64, a organization.Answers, locale string) error {
	if wrong := a.Invalid(); len(wrong) > 0 {
		return e.problem(http.StatusUnprocessableEntity, "INVALID_FIELD", wrong...)
	}
	d, err := e.load(ctx)
	if err != nil {
		return err
	}
	// A repeated request after a lost answer changes nothing.
	if d.Version >= expected && reflect.DeepEqual(d.Answers, a) {
		return nil
	}
	if d.Completed != nil {
		if d.Launched != nil {
			return e.problem(http.StatusConflict, "SETUP_COMPLETED")
		}
		if missing := a.Missing(); len(missing) > 0 {
			return e.problem(http.StatusUnprocessableEntity, "SETUP_INCOMPLETE", missing...)
		}
	}
	raw, err := json.Marshal(a)
	if err != nil {
		return err
	}
	saved, err := dbsql.New(e.tx).SaveStoreSetup(ctx, dbsql.SaveStoreSetupParams{OrganizationID: e.org, StoreID: e.shop, Version: expected, Answers: raw})
	if err != nil {
		return err
	}
	if saved != 1 {
		return e.problem(http.StatusConflict, "STALE_SETUP")
	}
	if before, business := d.Answers.Industry, a.Industry; business != before && d.Launched == nil {
		// The new version of the setup holds the lock that Apply needs.
		if err = starter.Apply(ctx, e.tx, starter.Shop{Organization: e.org, ID: e.shop, User: e.user}, business, locale); err != nil {
			return err
		}
	}
	if d.Completed == nil || a.Purchase == d.Answers.Purchase {
		return nil
	}
	return policy.SetPath(ctx, e.tx, e.r, e.org, e.shop, e.user, terms(a.Purchase))
}

func (e editor) finish(ctx context.Context, expected int64) error {
	d, err := e.load(ctx)
	if err != nil || d.Completed != nil {
		return err
	}
	if missing := d.Answers.Missing(); d.Version == expected && len(missing) > 0 {
		return e.problem(http.StatusUnprocessableEntity, "SETUP_INCOMPLETE", missing...)
	}
	done, err := dbsql.New(e.tx).FinishStoreSetup(ctx, dbsql.FinishStoreSetupParams{OrganizationID: e.org, StoreID: e.shop, Version: expected})
	if err != nil {
		return err
	}
	if done != 1 {
		return e.problem(http.StatusConflict, "STALE_SETUP")
	}
	if err = policy.Start(ctx, e.tx, e.org, e.shop, e.user, terms(d.Answers.Purchase)); err != nil {
		return err
	}
	return policy.StartSections(ctx, e.tx, e.org, e.shop)
}

// terms is the path that the answer stands for. The owner selects the ways to
// pay and to receive an order later.
func terms(purchase string) policy.Terms {
	return map[string]policy.Terms{
		organization.Self:  {Path: policy.Direct},
		organization.Quote: {Path: policy.Quote, Consultation: true},
		organization.Both:  {Path: policy.Direct, Consultation: true},
	}[purchase]
}

// purchase is the answer that stands for the terms. Terms without a path have
// none.
func purchase(t policy.Terms) string {
	switch {
	case t.Path == policy.Quote:
		return organization.Quote
	case t.Path == policy.Direct && t.Consultation:
		return organization.Both
	case t.Path == policy.Direct:
		return organization.Self
	}
	return ""
}
