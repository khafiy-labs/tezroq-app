package operator

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// A grant is a decision of the operator. It proves no payment, and the API
// accepts no payment data.

var (
	codePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{1,31}$`)
	errPlans    = &api.Error{Status: http.StatusForbidden, Code: "FORBIDDEN"}
	errPreview  = errors.New("operator: preview")

	// refusals maps the outcomes of platform_plan_change.
	refusals = map[string]error{
		"":                         errNotFound,
		"missing":                  errNotFound,
		"stale":                    &api.Error{Status: http.StatusConflict, Code: "PLAN_STALE"},
		"closed":                   &api.Error{Status: http.StatusConflict, Code: "PLAN_CLOSED"},
		"overlap":                  &api.Error{Status: http.StatusConflict, Code: "PLAN_OVERLAP"},
		"key_reused":               &api.Error{Status: http.StatusConflict, Code: "IDEMPOTENCY_KEY_REUSED"},
		"period":                   invalid("ends_at"),
		"metric":                   invalid("metric"),
		"request_plan":             invalid("plan_code"),
		"plan_version_unpublished": invalid("plan_version"),
		"plan_ceiling":             invalid("amount"),
	}
)

func (h handler) registerPlans(r chi.Router) {
	r.Get("/me", h.me)
	r.Get("/plans", h.catalog)
	r.Get("/plan-stats", h.planStats)
	r.Put("/plans/{code}/draft", h.saveDraft)
	r.Post("/plans/{code}/draft/publish", h.publish)
	r.Get("/plan-requests", h.requests)
	r.Get("/plan-requests/{id}", h.request)
	r.Get("/stores/{id}/plan", h.plan)
	r.Post("/stores/{id}/plan/grants", h.grant)
	r.Post("/stores/{id}/plan/grants/{grant_id}/end", h.moveGrant)
	r.Post("/stores/{id}/plan/overrides", h.override)
	r.Post("/stores/{id}/plan/overrides/{override_id}/end", h.endOverride)
	r.Post("/stores/{id}/plan/requests/{request_id}/status", h.decide)
	r.Post("/stores/{id}/plan/orders/{order_id}/reversal", h.reverse)
}

// plans is tx for an admin that also manages the plans. The database functions
// repeat this check.
func (h handler) plans(w http.ResponseWriter, r *http.Request, write bool, fn func(context.Context, *dbsql.Queries, pgx.Tx) (any, error)) {
	h.run(w, r, write, func(tx pgx.Tx, _ *login.Seller) (any, error) {
		q := dbsql.New(tx)
		allowed, err := q.IsPlanOperator(r.Context())
		if err != nil {
			return nil, err
		}
		if !allowed {
			return nil, errPlans
		}
		return fn(r.Context(), q, tx)
	})
}

func (h handler) plan(w http.ResponseWriter, r *http.Request) {
	h.plans(w, r, false, func(ctx context.Context, q *dbsql.Queries, _ pgx.Tx) (any, error) {
		return readPlan(ctx, q, chi.URLParam(r, "id"), nil)
	})
}

func readPlan(ctx context.Context, q *dbsql.Queries, shop string, at *time.Time) (any, error) {
	out, err := q.GetPlatformPlan(ctx, dbsql.GetPlatformPlanParams{StoreID: shop, At: at})
	if err == nil && out == nil {
		err = errNotFound
	}
	return out, err
}

// confirmation is in each change of a plan. A preview runs the same change and
// removes it again, so it shows the true result.
type confirmation struct {
	Preview bool `json:"preview"`
	Confirm bool `json:"confirm"`
}

// change is the input of one operation of platform_plan_change.
type change struct {
	operation string
	input     any
	confirmation
	// key is only for a change that adds a record.
	key *string
	// at is the moment of the limits in a preview.
	at *time.Time
}

func (h handler) changePlan(w http.ResponseWriter, r *http.Request, prepare func() (change, error)) {
	h.plans(w, r, true, func(ctx context.Context, q *dbsql.Queries, tx pgx.Tx) (any, error) {
		c, err := prepare()
		if err != nil {
			return nil, err
		}
		if c.Preview == c.Confirm {
			return nil, invalid("confirm")
		}
		raw, err := json.Marshal(c.input)
		if err != nil {
			return nil, err
		}
		params := dbsql.ChangeStorePlanParams{StoreID: chi.URLParam(r, "id"), Operation: c.operation, Change: raw, Key: c.key}
		if c.key != nil {
			digest := sha256.Sum256(raw)
			params.Digest = digest[:]
		}
		var out any
		err = pgx.BeginFunc(ctx, tx, func(tx pgx.Tx) error {
			q := q.WithTx(tx)
			outcome, err := q.ChangeStorePlan(ctx, params)
			if err != nil {
				return err
			}
			if outcome != "done" && outcome != "repeated" {
				if refused := refusals[outcome]; refused != nil {
					return refused
				}
				return errors.New("operator: unknown outcome " + outcome)
			}
			var at *time.Time
			if c.Preview && c.at != nil {
				// PostgreSQL also rounds the saved end to a microsecond.
				moment := c.at.Round(time.Microsecond)
				at = &moment
			}
			if out, err = readPlan(ctx, q, params.StoreID, at); err == nil && c.Preview {
				err = errPreview
			}
			return err
		})
		if errors.Is(err, errPreview) {
			err = nil
		}
		return out, err
	})
}

func idempotencyKey(r *http.Request) (*string, error) {
	key := r.Header.Get("Idempotency-Key")
	if key == "" || len(key) > 128 || !utf8.ValidString(key) || strings.ContainsFunc(key, unicode.IsControl) {
		return nil, invalid("Idempotency-Key")
	}
	return &key, nil
}

// reference names a record and the version that the operator saw.
type reference struct {
	ID      string `json:"id"`
	Version int64  `json:"version"`
}

func (v *reference) valid() bool {
	return v == nil || uuidPattern.MatchString(v.ID) && v.Version > 0
}

func (h handler) grant(w http.ResponseWriter, r *http.Request) {
	h.changePlan(w, r, func() (change, error) {
		var in struct {
			Plan     string     `json:"plan_code"`
			Version  int32      `json:"plan_version"`
			StartsAt *time.Time `json:"starts_at"`
			EndsAt   *time.Time `json:"ends_at"`
			Trial    bool       `json:"trial"`
			Reason   string     `json:"reason"`
			Request  *reference `json:"request"`
			Replaces *reference `json:"replaces"`
			confirmation
		}
		if err := decode(r, &in); err != nil {
			return change{}, err
		}
		key, err := idempotencyKey(r)
		if err != nil {
			return change{}, err
		}
		if in.Reason, err = cause(in.Reason); err != nil {
			return change{}, err
		}
		switch {
		case !codePattern.MatchString(in.Plan) || in.Plan == "free":
			err = invalid("plan_code")
		case in.Version < 1:
			err = invalid("plan_version")
		case in.EndsAt == nil:
			err = invalid("ends_at")
		case !in.Request.valid():
			err = invalid("request")
		case !in.Replaces.valid():
			err = invalid("replaces")
		}
		if err != nil {
			return change{}, err
		}
		input := map[string]any{"plan_code": in.Plan, "plan_version": in.Version, "starts_at": in.StartsAt, "ends_at": in.EndsAt, "trial": in.Trial, "reason": in.Reason}
		if in.Request != nil {
			input["request_id"], input["request_version"] = in.Request.ID, in.Request.Version
		}
		if in.Replaces != nil {
			input["replaces_id"], input["replaces_version"] = in.Replaces.ID, in.Replaces.Version
		}
		return change{operation: "grant", input: input, confirmation: in.confirmation, key: key, at: in.StartsAt}, nil
	})
}

// target is the change of one record in the path.
type target struct {
	Version int64      `json:"version"`
	EndsAt  *time.Time `json:"ends_at"`
	// Now stops the grant at once. A missing end must not do this.
	Now    bool   `json:"now"`
	Reason string `json:"reason"`
	confirmation
}

func (h handler) moveGrant(w http.ResponseWriter, r *http.Request) {
	h.changePlan(w, r, func() (change, error) {
		in, input, err := readTarget(r, "grant_id")
		if err != nil {
			return change{}, err
		}
		if in.Now == (in.EndsAt != nil) {
			return change{}, invalid("ends_at")
		}
		if in.EndsAt != nil {
			input["ends_at"] = in.EndsAt
		}
		return change{operation: "move", input: input, confirmation: in.confirmation, at: in.EndsAt}, nil
	})
}

func (h handler) endOverride(w http.ResponseWriter, r *http.Request) {
	h.changePlan(w, r, func() (change, error) {
		in, input, err := readTarget(r, "override_id")
		if err == nil && !in.Now {
			err = invalid("now")
		}
		return change{operation: "override_end", input: input, confirmation: in.confirmation}, err
	})
}

func readTarget(r *http.Request, param string) (target, map[string]any, error) {
	id := chi.URLParam(r, param)
	if !uuidPattern.MatchString(id) {
		return target{}, nil, errNotFound
	}
	var in target
	if err := decode(r, &in); err != nil {
		return target{}, nil, err
	}
	reason, err := cause(in.Reason)
	return in, map[string]any{"id": id, "version": in.Version, "reason": reason}, err
}

func (h handler) override(w http.ResponseWriter, r *http.Request) {
	h.changePlan(w, r, func() (change, error) {
		var in struct {
			Metric   string     `json:"metric"`
			Amount   *int64     `json:"amount"`
			StartsAt *time.Time `json:"starts_at"`
			EndsAt   *time.Time `json:"ends_at"`
			Reason   string     `json:"reason"`
			confirmation
		}
		if err := decode(r, &in); err != nil {
			return change{}, err
		}
		key, err := idempotencyKey(r)
		if err != nil {
			return change{}, err
		}
		if in.Reason, err = cause(in.Reason); err != nil {
			return change{}, err
		}
		switch {
		case !codePattern.MatchString(in.Metric):
			err = invalid("metric")
		case in.Amount == nil || *in.Amount < 0:
			err = invalid("amount")
		case in.EndsAt == nil:
			err = invalid("ends_at")
		}
		return change{operation: "override", confirmation: in.confirmation, key: key, at: in.StartsAt,
			input: map[string]any{"metric": in.Metric, "amount": in.Amount, "starts_at": in.StartsAt, "ends_at": in.EndsAt, "reason": in.Reason}}, err
	})
}

// reverse takes an order that an error of the platform created out of the
// monthly limit. A cancelled order of a buyer still counts.
func (h handler) reverse(w http.ResponseWriter, r *http.Request) {
	h.changePlan(w, r, func() (change, error) {
		id := chi.URLParam(r, "order_id")
		if !uuidPattern.MatchString(id) {
			return change{}, errNotFound
		}
		var in struct {
			Reason string `json:"reason"`
			confirmation
		}
		if err := decode(r, &in); err != nil {
			return change{}, err
		}
		reason, err := cause(in.Reason)
		return change{operation: "order_reversal", input: map[string]any{"id": id, "reason": reason}, confirmation: in.confirmation}, err
	})
}

// decide moves a request to contacting or rejected. Only a grant activates it.
func (h handler) decide(w http.ResponseWriter, r *http.Request) {
	h.changePlan(w, r, func() (change, error) {
		id := chi.URLParam(r, "request_id")
		if !uuidPattern.MatchString(id) {
			return change{}, errNotFound
		}
		var in struct {
			Version int64  `json:"version"`
			Status  string `json:"status"`
			Reason  string `json:"reason"`
		}
		if err := decode(r, &in); err != nil {
			return change{}, err
		}
		input := map[string]any{"id": id, "version": in.Version, "status": in.Status}
		switch in.Status {
		case "contacting":
		case "rejected":
			reason, err := cause(in.Reason)
			if err != nil {
				return change{}, err
			}
			input["reason"] = reason
		default:
			return change{}, invalid("status")
		}
		return change{operation: "request", input: input, confirmation: confirmation{Confirm: true}}, nil
	})
}
