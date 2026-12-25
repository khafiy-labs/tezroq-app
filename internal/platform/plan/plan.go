// Package plan decides what the plan of a store permits (docs/adr/ADR-002.md).
//
// Only an action that takes a new place calls Authorize. Work on an order that
// exists, a refund, an export and a chat never depend on the plan.
package plan

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
)

// Action is something that takes a place in a plan.
type Action string

const (
	AddProduct   Action = "product.add"
	AddSKU       Action = "sku.add"
	AddCategory  Action = "category.add"
	AddImage     Action = "product.image_add"
	AddStaff     Action = "staff.invite"
	PlaceOrder   Action = "order.place"
	ImportJob    Action = "import.job"
	ImportRows   Action = "import.rows"
	StoreCatalog Action = "catalog.upload"
)

// rule connects an action with its limit and the permission of a member.
type rule struct {
	metric     string
	permission access.Action
	// buyer permits the action to a verified buyer, who has no role.
	buyer bool
	// free is what the owner can do to get a place without another plan.
	free string
	// grace permits a few places above the limit for 24 hours.
	grace bool
}

const upgrade = "request_plan"

// rules is the full list. An action that is not here is refused.
var rules = map[Action]rule{
	AddProduct:   {metric: "products", permission: access.CatalogWrite, free: "archive_product"},
	AddSKU:       {metric: "skus", permission: access.CatalogWrite, free: "deactivate_variant"},
	AddCategory:  {metric: "categories", permission: access.CatalogWrite, free: "delete_category"},
	AddImage:     {metric: "product_images", permission: access.CatalogWrite, free: "delete_image"},
	AddStaff:     {metric: "staff", permission: access.StaffManage, free: "remove_staff"},
	PlaceOrder:   {metric: "orders", permission: access.OrderCreate, buyer: true, free: upgrade, grace: true},
	ImportJob:    {metric: "import_job_rows", permission: access.CatalogWrite, free: "split_import"},
	ImportRows:   {metric: "import_rows", permission: access.CatalogWrite, free: upgrade},
	StoreCatalog: {metric: "storage_bytes", permission: access.MediaWrite, free: "delete_image"},
}

// Modes of tezroq.plan_rollout.
const (
	off     = "off"
	shadow  = "shadow"
	enforce = "enforce"
)

var (
	// ErrDenied means that the action is unknown or that the role, the store
	// configuration or the service does not permit it.
	ErrDenied = &api.Error{Status: http.StatusForbidden, Code: "FORBIDDEN"}
	// ErrSuspended means that the platform stopped the store.
	ErrSuspended = &api.Error{Status: http.StatusForbidden, Code: "STORE_SUSPENDED"}
	errUnknown   = errors.New("plan: the limit is unknown")
)

// Factors are the parts of the formula of ADR-002. The zero value permits nothing.
type Factors struct {
	Implemented, Platform, Entitled, Configured, Permitted, Operational bool
}

// Enabled reports whether each part permits the action.
func (f Factors) Enabled() bool {
	return f.Implemented && f.Platform && f.Entitled && f.Configured && f.Permitted && f.Operational
}

// Refusal is an answer of the plan. It has details only for the seller.
type Refusal struct {
	// Excluded means that the plan does not include the feature at all.
	Excluded      bool       `json:"-"`
	Metric        string     `json:"metric"`
	Used          int64      `json:"used"`
	Limit         int64      `json:"limit"`
	ResetAt       *time.Time `json:"reset_at"`
	AllowedAction string     `json:"allowed_action"`
}

func (e *Refusal) Error() string { return e.code() + " " + e.Metric }

func (e *Refusal) code() string {
	if e.Excluded {
		return "FEATURE_NOT_ENTITLED"
	}
	return "LIMIT_REACHED"
}

// Problem describes the refusal to a seller. Do not send it to a buyer.
func (e *Refusal) Problem() api.Problem {
	status := http.StatusConflict
	if e.Excluded {
		status = http.StatusForbidden
	}
	return api.Problem{Status: status, Module: "plan", Code: e.code(), Extra: map[string]any{"plan": e}}
}

func (e *Refusal) WriteError(w http.ResponseWriter) { e.Problem().WriteError(w) }

// Check is one action of the current transaction. The caller takes the store
// and the member from the session, never from the request body.
type Check struct {
	Action Action
	// Member is nil for a verified buyer and for an invited person.
	Member *access.Member
	// Invited means that a valid invitation gives the permission.
	Invited bool
	// Unconfigured and Unavailable are the state of the store and of the service.
	Unconfigured, Unavailable bool
	// Units is the number of new places. Zero means one.
	Units int64
	// Source is the product of AddImage.
	Source string
}

func (c Check) factors(r rule, known, frozen bool) Factors {
	return Factors{
		Implemented: known,
		Platform:    !frozen,
		Entitled:    true,
		Configured:  !c.Unconfigured,
		Permitted:   c.Member == nil && (r.buyer || c.Invited && c.Action == AddStaff) || c.Member != nil && c.Member.Allows(r.permission),
		Operational: !c.Unavailable,
	}
}

// Authorize refuses an action that the current transaction must not do. Call it
// before the new record, and roll back the transaction on an error. The tenant
// context of the store must be active.
//
// A refusal of the plan is a *Refusal. In the enforce mode an error refuses the
// action. In the shadow mode it only goes to the log.
func Authorize(ctx context.Context, tx pgx.Tx, org, shop string, c Check) error {
	r, known := rules[c.Action]
	if !c.factors(r, known, false).Enabled() {
		return ErrDenied
	}
	q := dbsql.New(tx)
	gate, err := q.GetPlanGate(ctx, dbsql.GetPlanGateParams{Metric: r.metric, OrganizationID: org, StoreID: shop})
	if err != nil {
		return err
	}
	if !c.factors(r, known, gate.Frozen).Enabled() {
		return ErrSuspended
	}
	switch gate.Mode {
	case off:
		return nil
	case shadow:
		// A savepoint keeps the transaction of the seller usable after an error.
		if err := pgx.BeginFunc(ctx, tx, func(tx pgx.Tx) error {
			err := capacity(ctx, tx, r, c, shadow)
			var refused *Refusal
			if errors.As(err, &refused) {
				return dbsql.New(tx).NotePlanRefusal(ctx, r.metric)
			}
			return err
		}); err != nil {
			slog.WarnContext(ctx, "plan shadow check failed", "metric", r.metric, "error", err)
		}
		return ctx.Err()
	case enforce:
		// The next statement gets a fresh snapshot after the wait, so it sees
		// each place and each plan change that was committed before.
		if err := q.LockKey(ctx, strings.Join([]string{org, shop, "plan", r.metric}, "/")); err != nil {
			return err
		}
		return capacity(ctx, tx, r, c, enforce)
	}
	return errUnknown
}

// preview is a capacity check that starts no grace.
const preview = "preview"

func capacity(ctx context.Context, tx pgx.Tx, r rule, c Check, mode string) error {
	params := dbsql.GetPlanCapacityParams{Metric: r.metric}
	if c.Source != "" {
		params.Source = &c.Source
	}
	q := dbsql.New(tx)
	now, err := q.GetPlanCapacity(ctx, params)
	if err != nil {
		return err
	}
	if now.Cap < 0 || now.Used < 0 {
		return errUnknown
	}
	above := now.Used + max(c.Units, 1) - now.Cap
	if above <= 0 {
		return nil
	}
	if r.grace {
		grace, err := q.GetOrderGrace(ctx, mode == shadow)
		if err != nil {
			return err
		}
		if above <= grace.Extra && !grace.Ended {
			if mode == enforce && !grace.Started {
				return q.StartOrderGrace(ctx)
			}
			return nil
		}
	}
	e := &Refusal{Excluded: now.Cap == 0, Metric: r.metric, Used: now.Used, Limit: now.Cap, AllowedAction: r.free}
	if e.Excluded {
		e.AllowedAction = upgrade
	}
	if now.Monthly {
		e.ResetAt = &now.ResetAt
	}
	return e
}

// Preview returns the refusal that Authorize gives now in the enforce mode. It
// takes no lock and counts nothing, so only Authorize protects the action.
func Preview(ctx context.Context, tx pgx.Tx, org, shop string, c Check) (*Refusal, error) {
	r, known := rules[c.Action]
	if !known {
		return nil, ErrDenied
	}
	gate, err := dbsql.New(tx).GetPlanGate(ctx, dbsql.GetPlanGateParams{Metric: r.metric, OrganizationID: org, StoreID: shop})
	if err != nil || gate.Mode != enforce {
		return nil, err
	}
	err = capacity(ctx, tx, r, c, preview)
	var refused *Refusal
	if errors.As(err, &refused) {
		return refused, nil
	}
	return nil, err
}

// Level is the highest of 70, 90 and 100 percent that the usage reached, or 0.
func Level(used, limit int64) int {
	if limit <= 0 {
		return 0
	}
	for _, level := range []int64{100, 90, 70} {
		if used >= (limit*level+99)/100 {
			return int(level)
		}
	}
	return 0
}

// CountImport records the rows that an import created in this transaction.
func CountImport(ctx context.Context, tx pgx.Tx, rows int) error {
	return dbsql.New(tx).CountImportRows(ctx, int64(rows))
}

// Includes reports whether the plan has the action at all. It is for a screen.
// Only Authorize protects the action.
func Includes(ctx context.Context, tx pgx.Tx, org, shop string, a Action) (bool, error) {
	r, known := rules[a]
	if !known {
		return false, nil
	}
	q := dbsql.New(tx)
	gate, err := q.GetPlanGate(ctx, dbsql.GetPlanGateParams{Metric: r.metric, OrganizationID: org, StoreID: shop})
	if err != nil || gate.Mode != enforce {
		return err == nil, err
	}
	now, err := q.GetPlanCapacity(ctx, dbsql.GetPlanCapacityParams{Metric: r.metric})
	return err == nil && now.Cap > 0, err
}
