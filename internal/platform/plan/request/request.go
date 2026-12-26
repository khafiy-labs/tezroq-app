// Package request shows the plan of a store and takes the request of its owner
// for another plan. A request asks the platform for contact. It changes no plan
// and proves no payment.
package request

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/mail"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

const (
	// Submitted is the kind of the event that tells the platform about a request.
	Submitted = "plan.request_submitted.v1"
	// consentVersion names the text that the owner accepts in the form.
	consentVersion = "plan-contact-1"
	maxNote        = 1000
	maxEmail       = 254
	maxKey         = 128
	maxBody        = 16 << 10
	dailyRequests  = 5
)

var (
	errStore    = &api.Error{Status: http.StatusNotFound, Code: "STORE_NOT_FOUND"}
	errRole     = &api.Error{Status: http.StatusForbidden, Code: "FORBIDDEN"}
	errJSON     = &api.Error{Status: http.StatusBadRequest, Code: "INVALID_JSON"}
	errReused   = &api.Error{Status: http.StatusConflict, Code: "IDEMPOTENCY_KEY_REUSED"}
	errOpen     = &api.Error{Status: http.StatusConflict, Code: "PLAN_REQUEST_OPEN"}
	errChanged  = &api.Error{Status: http.StatusConflict, Code: "PLAN_CHANGED"}
	errLimit    = &api.Error{Status: http.StatusTooManyRequests, Code: "PLAN_REQUEST_LIMIT"}
	errNotFound = &api.Error{Status: http.StatusNotFound, Code: "PLAN_REQUEST_NOT_FOUND"}
	errStale    = &api.Error{Status: http.StatusConflict, Code: "PLAN_REQUEST_CHANGED"}

	uuidPattern     = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	planPattern     = regexp.MustCompile(`^[a-z][a-z0-9_]{1,31}$`)
	telegramPattern = regexp.MustCompile(`^@[A-Za-z][A-Za-z0-9_]{3,30}[A-Za-z0-9]$`)
	phonePattern    = regexp.MustCompile(`^\+[1-9][0-9]{7,14}$`)
	phoneSeparators = strings.NewReplacer(" ", "", "-", "", "(", "", ")", "")
)

func invalid(field string) error {
	return &api.Error{Status: http.StatusUnprocessableEntity, Code: "INVALID_PLAN_REQUEST", Field: field}
}

// Contact is where the owner wants an answer.
type Contact struct {
	Kind     string `json:"kind"`
	Value    string `json:"value"`
	Verified bool   `json:"verified"`
}

// Current is the plan that applies now.
type Current struct {
	Code       string     `json:"code"`
	Version    int32      `json:"version"`
	NameUz     string     `json:"name_uz"`
	NameRu     string     `json:"name_ru"`
	PriceMinor int64      `json:"price_minor"`
	Currency   string     `json:"currency"`
	StartsAt   *time.Time `json:"starts_at"`
	EndsAt     *time.Time `json:"ends_at"`
	// AccessUntil is the end of the 72 hours after EndsAt.
	AccessUntil *time.Time `json:"access_until"`
	Expired     bool       `json:"expired"`
}

// Usage is one limit of the plan. A null value is unknown.
type Usage struct {
	Metric string `json:"metric"`
	Used   *int64 `json:"used"`
	Limit  *int64 `json:"limit"`
	// Each marks a limit of one record, which has no total for the store.
	Each     bool       `json:"each"`
	Enforced bool       `json:"enforced"`
	ResetAt  *time.Time `json:"reset_at"`
	// Level is 70, 90 or 100 when the usage reached this percent.
	Level int    `json:"level"`
	Grace *Grace `json:"grace,omitempty"`
}

// Grace is the only period of a month with orders above the limit.
type Grace struct {
	Extra    int64      `json:"extra"`
	StartsAt *time.Time `json:"started_at"`
	EndsAt   *time.Time `json:"ends_at"`
}

// Overview is the plan screen. A member that is not the owner gets no offer,
// no request and no contact.
type Overview struct {
	Plan       Current                       `json:"plan"`
	Usage      []Usage                       `json:"usage"`
	CanRequest bool                          `json:"can_request"`
	Plans      []dbsql.ListPublishedPlansRow `json:"plans,omitempty"`
	Request    *dbsql.ListPlanRequestsRow    `json:"request,omitempty"`
	Contacts   []Contact                     `json:"contacts,omitempty"`
}

type application struct {
	Plan    string `json:"plan_code"`
	Version int32  `json:"plan_version"`
	Contact struct {
		Kind  string `json:"kind"`
		Value string `json:"value"`
	} `json:"contact"`
	Note string `json:"note"`
	// Consent permits the platform to use the contact for this request only.
	Consent bool `json:"consent"`
}

// check normalizes the input, so that a retry has the same digest.
func (a *application) check() error {
	if !planPattern.MatchString(a.Plan) || a.Plan == "free" {
		return invalid("plan_code")
	}
	if a.Version < 1 {
		return invalid("plan_version")
	}
	value, ok := normalize(a.Contact.Kind, a.Contact.Value)
	if !ok {
		return invalid("contact")
	}
	a.Contact.Value = value
	if a.Note = clean(a.Note); utf8.RuneCountInString(a.Note) > maxNote {
		return invalid("note")
	}
	if !a.Consent {
		return invalid("consent")
	}
	return nil
}

// clean keeps the lines of a note and removes other control characters. Bidi
// marks can show an operator another text than the owner wrote.
func clean(text string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if r == '\n' {
			return r
		}
		if r == utf8.RuneError || unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return -1
		}
		return r
	}, strings.ReplaceAll(text, "\r\n", "\n")))
}

func normalize(kind, value string) (string, bool) {
	value = strings.TrimSpace(value)
	switch kind {
	case "telegram":
		if value != "" && value[0] != '@' {
			value = "@" + value
		}
		return value, telegramPattern.MatchString(value)
	case "phone":
		value = phoneSeparators.Replace(value)
		switch {
		case len(value) == 9 && !strings.HasPrefix(value, "+"):
			value = "+998" + value
		case len(value) == 12 && strings.HasPrefix(value, "998"):
			value = "+" + value
		}
		return value, phonePattern.MatchString(value)
	case "email":
		address, err := mail.ParseAddress(value)
		return value, err == nil && address.Address == value && len(value) <= maxEmail
	}
	return "", false
}

type handler struct{ stores store.Handler }

// Register mounts the plan routes of the seller panel.
func Register(router chi.Router, stores store.Handler) {
	h := handler{stores}
	slots := api.NewLimiter(64)
	// The public list has its own slots, so visitors cannot block the panel.
	router.Get("/api/v1/plans", api.NewLimiter(8).Wrap("plan", "", h.published))
	const root = "/api/v1/stores/{store_id}/plan"
	router.Get(root, slots.Wrap("plan", "", h.overview))
	router.Get(root+"/requests", slots.Wrap("plan", "", h.history))
	router.Post(root+"/requests", slots.Wrap("plan", "", h.submit))
	router.Post(root+"/requests/{request_id}/cancel", slots.Wrap("plan", "", h.cancel))
}

// published lists the last published version of each plan for a visitor without
// a session. It reads no store, and the database hides the drafts.
func (h handler) published(w http.ResponseWriter, r *http.Request) {
	plans, err := dbsql.New(h.stores.DB).ListPublishedPlans(r.Context())
	if err != nil {
		store.Fail(w, err)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=300")
	api.JSON(w, http.StatusOK, map[string]any{"plans": plans})
}

func decode(w http.ResponseWriter, r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
	dec.DisallowUnknownFields()
	if dec.Decode(v) != nil || dec.Decode(new(any)) != io.EOF {
		return errJSON
	}
	return nil
}

// member scopes tx to the store of the session.
func member(ctx context.Context, tx pgx.Tx, r *http.Request, user string, s *login.Seller) (access.Member, error) {
	if s.StoreID != chi.URLParam(r, "store_id") {
		return access.Member{}, errStore
	}
	if err := store.Active(ctx, tx, user, s, access.StoreRead); err != nil {
		return access.Member{}, err
	}
	return access.Load(ctx, tx, s.OrganizationID, s.StoreID, user)
}

// manages reports whether the member can speak for the store. Support access
// has the permissions of an owner, but it is not the customer.
func manages(m access.Member) bool { return m.Allows(access.PlanManage) && !m.Support }

func (h handler) owner(w http.ResponseWriter, r *http.Request, write bool, status int, fn func(context.Context, *dbsql.Queries, pgx.Tx, *login.Seller, string) (any, error)) {
	h.stores.SellerStatus(w, r, write, status, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		m, err := member(r.Context(), tx, r, user, s)
		if err != nil {
			return nil, err
		}
		if !manages(m) {
			return nil, errRole
		}
		return fn(r.Context(), dbsql.New(tx), tx, s, user)
	})
}

func (h handler) overview(w http.ResponseWriter, r *http.Request) {
	h.stores.SellerStatus(w, r, false, http.StatusOK, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		ctx := r.Context()
		m, err := member(ctx, tx, r, user, s)
		if err != nil {
			return nil, err
		}
		q := dbsql.New(tx)
		out := Overview{CanRequest: manages(m)}
		if out.Plan, err = current(ctx, q); err != nil {
			return nil, err
		}
		if out.Usage, err = usage(ctx, q); err != nil || !out.CanRequest {
			return out, err
		}
		if out.Plans, err = q.ListPublishedPlans(ctx); err != nil {
			return nil, err
		}
		requests, err := q.ListPlanRequests(ctx, dbsql.ListPlanRequestsParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID})
		if err != nil {
			return nil, err
		}
		for i := range requests {
			if requests[i].ClosedAt == nil {
				out.Request = &requests[i]
			}
		}
		if s.Email != "" {
			out.Contacts = []Contact{{Kind: "email", Value: s.Email, Verified: true}}
		}
		return out, nil
	})
}

func current(ctx context.Context, q *dbsql.Queries) (Current, error) {
	p, err := q.GetCurrentPlan(ctx)
	if err != nil {
		return Current{}, err
	}
	out := Current{Code: p.Code, Version: p.Version, NameUz: p.NameUz, NameRu: p.NameRu, PriceMinor: p.PriceMinor, Currency: p.Currency,
		StartsAt: p.StartsAt, EndsAt: p.EndsAt, Expired: p.Expired}
	if p.EndsAt != nil {
		out.AccessUntil = &p.AccessUntil
	}
	return out, nil
}

func usage(ctx context.Context, q *dbsql.Queries) ([]Usage, error) {
	rows, err := q.ListPlanUsage(ctx)
	out := make([]Usage, len(rows))
	for i, x := range rows {
		out[i] = Usage{Metric: x.Metric, Each: x.Each, Enforced: x.Enforced}
		if x.Cap >= 0 {
			out[i].Limit = &rows[i].Cap
		}
		if x.Used >= 0 && !x.Each {
			out[i].Used = &rows[i].Used
		}
		if x.Monthly {
			out[i].ResetAt = &rows[i].ResetAt
		}
		if !x.Each {
			out[i].Level = plan.Level(x.Used, x.Cap)
		}
		if x.Metric != "orders" {
			continue
		}
		grace, err := q.GetOrderGrace(ctx, false)
		if err != nil {
			return nil, err
		}
		out[i].Grace = &Grace{Extra: grace.Extra}
		if grace.Started {
			end := grace.StartedAt.Add(24 * time.Hour)
			out[i].Grace.StartsAt, out[i].Grace.EndsAt = &grace.StartedAt, &end
		}
	}
	return out, err
}

func (h handler) history(w http.ResponseWriter, r *http.Request) {
	h.owner(w, r, false, http.StatusOK, func(ctx context.Context, q *dbsql.Queries, _ pgx.Tx, s *login.Seller, _ string) (any, error) {
		requests, err := q.ListPlanRequests(ctx, dbsql.ListPlanRequestsParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID})
		if requests == nil {
			requests = []dbsql.ListPlanRequestsRow{}
		}
		return map[string]any{"requests": requests}, err
	})
}

func find(ctx context.Context, q *dbsql.Queries, s *login.Seller, id string) (any, error) {
	requests, err := q.ListPlanRequests(ctx, dbsql.ListPlanRequestsParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID})
	if err != nil {
		return nil, err
	}
	for _, x := range requests {
		if x.ID == id {
			return x, nil
		}
	}
	return nil, errNotFound
}

func (h handler) submit(w http.ResponseWriter, r *http.Request) {
	h.owner(w, r, true, http.StatusCreated, func(ctx context.Context, q *dbsql.Queries, tx pgx.Tx, s *login.Seller, user string) (any, error) {
		key := r.Header.Get("Idempotency-Key")
		if key == "" || len(key) > maxKey || !utf8.ValidString(key) || strings.ContainsFunc(key, unicode.IsControl) {
			return nil, invalid("Idempotency-Key")
		}
		var in application
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		if err := in.check(); err != nil {
			return nil, err
		}
		raw, err := json.Marshal(in)
		if err != nil {
			return nil, err
		}
		digest := sha256.Sum256(raw)
		// Requests of one store wait here, so the checks below see each other.
		if err := q.LockKey(ctx, s.OrganizationID+"/"+s.StoreID+"/plan/request"); err != nil {
			return nil, err
		}
		prior, err := q.FindPlanRequest(ctx, dbsql.FindPlanRequestParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, RequestKey: key})
		if err == nil {
			if !bytes.Equal(prior.RequestDigest, digest[:]) {
				return nil, errReused
			}
			return find(ctx, q, s, prior.ID)
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
		if err := offered(ctx, q, in); err != nil {
			return nil, err
		}
		n, err := q.CountPlanRequests(ctx, dbsql.CountPlanRequestsParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID})
		if err != nil {
			return nil, err
		}
		if n.Open > 0 {
			return nil, errOpen
		}
		if n.Recent >= dailyRequests {
			return nil, errLimit
		}
		row := dbsql.CreatePlanRequestParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, PlanCode: in.Plan, PlanVersion: in.Version,
			RequesterID: user, ContactKind: in.Contact.Kind, Contact: &in.Contact.Value, ConsentVersion: consentVersion, RequestKey: key, RequestDigest: digest[:],
			ContactVerified: in.Contact.Kind == "email" && s.Email != "" && strings.EqualFold(in.Contact.Value, s.Email)}
		if in.Note != "" {
			row.Note = &in.Note
		}
		id, err := q.CreatePlanRequest(ctx, row)
		if err != nil {
			return nil, err
		}
		if err := outbox.Publish(ctx, tx, s.OrganizationID, s.StoreID, Submitted, ""); err != nil {
			return nil, err
		}
		return find(ctx, q, s, id)
	})
}

// offered accepts only the version that the owner can see now.
func offered(ctx context.Context, q *dbsql.Queries, in application) error {
	plans, err := q.ListPublishedPlans(ctx)
	if err != nil {
		return err
	}
	for _, p := range plans {
		if p.Code == in.Plan {
			if p.Version != in.Version {
				return errChanged
			}
			return nil
		}
	}
	return invalid("plan_code")
}

func (h handler) cancel(w http.ResponseWriter, r *http.Request) {
	h.owner(w, r, true, http.StatusOK, func(ctx context.Context, q *dbsql.Queries, _ pgx.Tx, s *login.Seller, _ string) (any, error) {
		id := chi.URLParam(r, "request_id")
		if !uuidPattern.MatchString(id) {
			return nil, errNotFound
		}
		var in struct {
			Version int64 `json:"version"`
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		outcome, err := q.CancelPlanRequest(ctx, dbsql.CancelPlanRequestParams{ID: id, Version: in.Version})
		if err != nil {
			return nil, err
		}
		switch outcome {
		case "cancelled":
			return find(ctx, q, s, id)
		case "stale":
			return nil, errStale
		}
		return nil, errNotFound
	})
}
