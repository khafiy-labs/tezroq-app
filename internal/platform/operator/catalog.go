package operator

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// open means submitted or contacting.
var requestStates = []string{"open", "all", "submitted", "contacting", "activated", "rejected", "cancelled"}

// me tells the panel which pages this admin can use.
func (h handler) me(w http.ResponseWriter, r *http.Request) {
	h.run(w, r, false, func(tx pgx.Tx, _ *login.Seller) (any, error) {
		allowed, err := dbsql.New(tx).IsPlanOperator(r.Context())
		return map[string]bool{"manages_plans": allowed}, err
	})
}

func (h handler) catalog(w http.ResponseWriter, r *http.Request) {
	h.plans(w, r, false, func(ctx context.Context, q *dbsql.Queries, _ pgx.Tx) (any, error) { return q.GetPlanCatalog(ctx) })
}

// planStats has the numbers of the rollout. A grant proves no payment, so the
// answer has no revenue.
func (h handler) planStats(w http.ResponseWriter, r *http.Request) {
	h.plans(w, r, false, func(ctx context.Context, q *dbsql.Queries, _ pgx.Tx) (any, error) { return q.GetPlanStats(ctx) })
}

func (h handler) saveDraft(w http.ResponseWriter, r *http.Request) {
	h.changeDraft(w, r, func() (dbsql.ChangePlanDraftParams, error) {
		var in struct {
			// Revision is null for a new draft.
			Revision *string                    `json:"revision"`
			Price    *int64                     `json:"price_minor"`
			Limits   map[string]json.RawMessage `json:"limits"`
		}
		if err := decode(r, &in); err != nil {
			return dbsql.ChangePlanDraftParams{}, err
		}
		if in.Limits == nil {
			return dbsql.ChangePlanDraftParams{}, invalid("limits")
		}
		limits, err := json.Marshal(in.Limits)
		return dbsql.ChangePlanDraftParams{Revision: in.Revision, PriceMinor: in.Price, Limits: limits}, err
	})
}

// publish makes the draft permanent. The stores keep their versions, and a new
// grant can use this version.
func (h handler) publish(w http.ResponseWriter, r *http.Request) {
	h.changeDraft(w, r, func() (dbsql.ChangePlanDraftParams, error) {
		var in struct {
			Revision string `json:"revision"`
			Confirm  bool   `json:"confirm"`
		}
		err := decode(r, &in)
		switch {
		case err != nil:
		case in.Revision == "":
			err = invalid("revision")
		case !in.Confirm:
			err = invalid("confirm")
		}
		return dbsql.ChangePlanDraftParams{Revision: &in.Revision, Limits: json.RawMessage("{}"), Publish: true}, err
	})
}

func (h handler) changeDraft(w http.ResponseWriter, r *http.Request, prepare func() (dbsql.ChangePlanDraftParams, error)) {
	h.plans(w, r, true, func(ctx context.Context, q *dbsql.Queries, _ pgx.Tx) (any, error) {
		params, err := prepare()
		if err != nil {
			return nil, err
		}
		if params.PlanCode = chi.URLParam(r, "code"); !codePattern.MatchString(params.PlanCode) {
			return nil, errNotFound
		}
		outcome, err := q.ChangePlanDraft(ctx, params)
		if err != nil {
			return nil, err
		}
		if metric, ok := strings.CutPrefix(outcome, "limit:"); ok {
			return nil, invalid(strings.TrimSuffix("limits."+metric, "."))
		}
		switch outcome {
		case "done":
			return q.GetPlanCatalog(ctx)
		case "price":
			return nil, invalid("price_minor")
		}
		if refused := refusals[outcome]; refused != nil {
			return nil, refused
		}
		return nil, errors.New("operator: unknown outcome " + outcome)
	})
}

func (h handler) requests(w http.ResponseWriter, r *http.Request) {
	h.plans(w, r, false, func(ctx context.Context, q *dbsql.Queries, _ pgx.Tx) (any, error) {
		in := r.URL.Query()
		params := dbsql.ListPlatformPlanRequestsParams{State: in.Get("status"), Page: 25}
		if params.State == "" {
			params.State = "open"
		}
		if !slices.Contains(requestStates, params.State) {
			return nil, invalid("status")
		}
		for name, day := range map[string]*pgtype.Date{"from": &params.FirstDay, "to": &params.LastDay} {
			if text := in.Get(name); text != "" {
				date, err := time.Parse(time.DateOnly, text)
				if err != nil {
					return nil, invalid(name)
				}
				*day = pgtype.Date{Time: date, Valid: true}
			}
		}
		if in.Has("limit") {
			limit, err := strconv.ParseInt(in.Get("limit"), 10, 32)
			if err != nil || limit < 1 || limit > 100 {
				return nil, invalid("limit")
			}
			params.Page = int32(limit)
		}
		if cursor := in.Get("cursor"); cursor != "" {
			if !uuidPattern.MatchString(cursor) {
				return nil, invalid("cursor")
			}
			params.AfterID = &cursor
		}
		out, err := q.ListPlatformPlanRequests(ctx, params)
		if err == nil && out == nil {
			err = invalid("cursor")
		}
		return out, err
	})
}

func (h handler) request(w http.ResponseWriter, r *http.Request) {
	h.plans(w, r, false, func(ctx context.Context, q *dbsql.Queries, _ pgx.Tx) (any, error) {
		out, err := q.GetPlatformPlanRequest(ctx, chi.URLParam(r, "id"))
		if err == nil && out == nil {
			err = errNotFound
		}
		return out, err
	})
}
