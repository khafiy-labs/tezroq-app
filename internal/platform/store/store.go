// Package store lists a seller's stores, switches the active store and
// manages its public slug and local settings.
package store

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// ErrNotMember means the user has no active (unblocked) membership in the
// requested store.
var ErrNotMember = errors.New("store membership not found")

// Scope sets the RLS tenant context for the rest of tx after checking that
// userID is a member of the store or a platform admin with open access to it.
func Scope(ctx context.Context, tx pgx.Tx, userID, organizationID, storeID string) error {
	if err := tenant.User(ctx, tx, userID); err != nil {
		return err
	}
	var member bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM tezroq.memberships
 WHERE organization_id = $1::uuid AND store_id = $2::uuid AND user_id = $3::uuid
 AND blocked_at IS NULL)`, organizationID, storeID, userID).Scan(&member)
	if err == nil && !member {
		member, err = access.Supports(ctx, tx, organizationID, storeID, userID)
	}
	if err != nil {
		return err
	}
	if !member {
		return ErrNotMember
	}
	return tenant.Scope(ctx, tx, organizationID, storeID)
}

// Frozen reports whether a suspension refuses changes in the store. It does not
// refuse a platform admin with open access.
func Frozen(ctx context.Context, tx pgx.Tx, organizationID, storeID string) (bool, error) {
	var frozen bool
	err := tx.QueryRow(ctx, "SELECT tezroq.store_frozen($1::uuid,$2::uuid)", organizationID, storeID).Scan(&frozen)
	return frozen, err
}

// Settings is the active store as returned by the API.
type Settings struct {
	OrganizationID string `json:"organization_id"`
	StoreID        string `json:"store_id"`
	Name           string `json:"name"`
	Slug           string `json:"slug"`
	TimeZone       string `json:"time_zone"`
	Locale         string `json:"locale"`
	Currency       string `json:"currency"`
}

// Summary is one store in the seller's switch list.
type Summary struct {
	OrganizationID string `json:"organization_id"`
	StoreID        string `json:"store_id"`
	Name           string `json:"name"`
	Slug           string `json:"slug"`
	Role           string `json:"role"`
	Active         bool   `json:"active"`
	// Permissions lists the actions of Role. It helps a client hide screens.
	Permissions []string `json:"permissions"`
	// SuspendedReason is set while a platform admin keeps the store suspended.
	SuspendedReason string `json:"suspended_reason,omitempty"`
	// SupportUntil is the end of the temporary access of a platform admin.
	SupportUntil *time.Time `json:"support_until,omitempty"`
}

var (
	slugPattern     = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])$`)
	doubleHyphen    = regexp.MustCompile(`--`)
	currencyPattern = regexp.MustCompile(`^[A-Z]{3}$`)
	uuidPattern     = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	locales         = map[string]bool{"uz-Latn": true, "ru": true}
)

// maxName is the longest store name in characters, as in the admin panel.
const maxName = 120

func validName(v string) bool {
	return v != "" && utf8.RuneCountInString(v) <= maxName && !strings.ContainsFunc(v, unicode.IsControl)
}

func fail(w http.ResponseWriter, err error) {
	if transaction.Retryable(err) {
		err = &api.Error{Status: 409, Code: "CONFLICT"}
	}
	if custom, ok := err.(interface{ WriteError(http.ResponseWriter) }); ok {
		custom.WriteError(w)
		return
	}
	var e *api.Error
	if !errors.As(err, &e) {
		e = &api.Error{Status: 500, Code: "STORE_FAILED"}
	}
	e.WriteError(w)
}

var (
	errUnauthorized = &api.Error{Status: 401, Code: "UNAUTHORIZED"}
	errOrigin       = &api.Error{Status: 403, Code: "INVALID_ORIGIN"}
	errNotFound     = &api.Error{Status: 404, Code: "STORE_NOT_FOUND"}
	errNoStore      = &api.Error{Status: 409, Code: "STORE_NOT_SELECTED"}
	errForbidden    = &api.Error{Status: 403, Code: "FORBIDDEN"}
	errSuspended    = &api.Error{Status: 403, Code: "STORE_SUSPENDED"}
)

// Handler serves the store endpoints for sellers.
type Handler struct {
	DB     *pgxpool.Pool
	Media  Objects
	Origin string
	// Bot is the shared bot whose webhook this API receives. Zero means none.
	Bot int64
	// Invite emails an invitation token. Nil means that email is disabled.
	Invite func(to, token string) error
	// EventInterval is how often the dashboard stream polls; zero means 1s.
	EventInterval time.Duration
	// Platform is the path of the panel for platform admins.
	Platform string
	// anyStore permits writes while the active store is suspended.
	anyStore bool
}

// AnyStore returns a handler for writes that do not change the active store.
func (h Handler) AnyStore() Handler {
	h.anyStore = true
	return h
}

// Register mounts the store routes.
func (h Handler) Register(r chi.Router) {
	r.Get("/api/v1/stores", h.list)
	r.Post("/api/v1/session/store", h.switchStore)
	r.Get("/api/v1/store", h.get)
	r.Patch("/api/v1/store", h.update)
	r.Get("/api/v1/branches", h.branches)
	r.Get("/api/v1/branches/{branch_id}", h.branch)
	h.registerStaff(r)
	h.registerMedia(r)
	r.Get("/api/v1/stores/{store_id}/dashboard", h.dashboard)
	r.Get("/api/v1/stores/{store_id}/events", h.events)
	r.Post("/api/v1/stores/{store_id}/exports", h.export)
	r.Get("/api/v1/stores/{store_id}/jobs/{id}", h.export)
	r.Get("/api/v1/stores/{store_id}/jobs/{id}/download", h.export)
	r.Get("/api/v1/stores/{store_id}/reports/sales", h.salesReport)
	r.Get("/api/v1/stores/{store_id}/reports/sales/range", h.rangeReport)
	r.Get("/api/v1/stores/{store_id}/effective-config", h.config)
	r.Get("/api/v1/stores/{store_id}/settings", h.config)
	r.Patch("/api/v1/stores/{store_id}/settings", h.config)
}

// seller runs fn in one transaction with the authenticated seller.
func (h Handler) seller(w http.ResponseWriter, r *http.Request, write bool, fn func(pgx.Tx, string, *login.Seller) (any, error)) {
	h.SellerStatus(w, r, write, http.StatusOK, fn)
}

// SellerStatus runs a seller operation in a session-bound transaction and writes its response.
func (h Handler) SellerStatus(w http.ResponseWriter, r *http.Request, write bool, status int, fn func(pgx.Tx, string, *login.Seller) (any, error)) {
	h.sellerStatus(w, r, write, status, false, fn)
}

func (h Handler) sellerStatus(w http.ResponseWriter, r *http.Request, write bool, status int, reserve bool, fn func(pgx.Tx, string, *login.Seller) (any, error)) {
	out, err := h.sellerTx(r, write, reserve, fn)
	if err != nil {
		fail(w, err)
		return
	}
	if data, ok := out.(exportCSV); ok {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", "attachment; filename=sales.csv")
		w.Header().Set("Cache-Control", "private, no-store")
		_, _ = w.Write([]byte(data))
		return
	}
	if response, ok := out.(interface{ HTTPStatus() int }); ok {
		status = response.HTTPStatus()
	}
	api.JSON(w, status, out)
}

func (h Handler) list(w http.ResponseWriter, r *http.Request) {
	h.seller(w, r, false, func(tx pgx.Tx, userID string, s *login.Seller) (any, error) {
		stores := []Summary{}
		if userID == "" {
			return map[string]any{"stores": stores}, nil
		}
		ctx := r.Context()
		if err := tenant.User(ctx, tx, userID); err != nil {
			return nil, err
		}
		rows, err := tx.Query(ctx, `SELECT s.organization_id::text, s.id::text, s.name, s.slug, m.role,
 array(SELECT permission FROM tezroq.role_permissions p WHERE p.role = m.role ORDER BY permission), coalesce(s.suspended_reason,'')
 FROM tezroq.memberships m
 JOIN tezroq.stores s ON s.organization_id = m.organization_id AND s.id = m.store_id
 WHERE m.user_id = $1::uuid AND m.blocked_at IS NULL ORDER BY s.name, s.id LIMIT 200`, userID)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var x Summary
			if err := rows.Scan(&x.OrganizationID, &x.StoreID, &x.Name, &x.Slug, &x.Role, &x.Permissions, &x.SuspendedReason); err != nil {
				return nil, err
			}
			x.Active = x.OrganizationID == s.OrganizationID && x.StoreID == s.StoreID
			stores = append(stores, x)
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
		out := map[string]any{"stores": stores}
		var platform bool
		if err := tx.QueryRow(ctx, "SELECT tezroq.platform_actor()").Scan(&platform); err != nil || !platform {
			return out, err
		}
		out["platform_path"] = h.Platform
		x := Summary{Role: "owner"}
		err = tx.QueryRow(ctx, `SELECT organization_id::text, store_id::text, name, slug, until, coalesce(suspended_reason,''),
 array(SELECT permission FROM tezroq.role_permissions WHERE role = 'owner' ORDER BY permission) FROM tezroq.support_store()`).
			Scan(&x.OrganizationID, &x.StoreID, &x.Name, &x.Slug, &x.SupportUntil, &x.SuspendedReason, &x.Permissions)
		if errors.Is(err, pgx.ErrNoRows) {
			return out, nil
		}
		x.Active = x.OrganizationID == s.OrganizationID && x.StoreID == s.StoreID
		// A membership has priority over the temporary access.
		if !slices.ContainsFunc(stores, func(own Summary) bool { return own.StoreID == x.StoreID }) {
			out["stores"] = append(stores, x)
		}
		return out, err
	})
}

func decode(w http.ResponseWriter, r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if dec.Decode(v) != nil || dec.Decode(new(any)) != io.EOF {
		return &api.Error{Status: 400, Code: "INVALID_JSON"}
	}
	return nil
}

func (h Handler) switchStore(w http.ResponseWriter, r *http.Request) {
	var input struct {
		OrganizationID string `json:"organization_id"`
		StoreID        string `json:"store_id"`
	}
	if err := decode(w, r, &input); err != nil {
		fail(w, err)
		return
	}
	if !uuidPattern.MatchString(input.OrganizationID) || !uuidPattern.MatchString(input.StoreID) {
		fail(w, errNotFound)
		return
	}
	h.AnyStore().seller(w, r, true, func(tx pgx.Tx, userID string, s *login.Seller) (any, error) {
		if userID == "" {
			return nil, errNotFound
		}
		err := Scope(r.Context(), tx, userID, input.OrganizationID, input.StoreID)
		if errors.Is(err, ErrNotMember) {
			return nil, errNotFound
		}
		if err != nil {
			return nil, err
		}
		s.OrganizationID, s.StoreID = input.OrganizationID, input.StoreID
		return read(r.Context(), tx, input.OrganizationID, input.StoreID)
	})
}

// SellerTx runs fn like SellerStatus and leaves the response to the caller.
func (h Handler) SellerTx(r *http.Request, write bool, fn func(pgx.Tx, string, *login.Seller) (any, error)) (any, error) {
	return h.sellerTx(r, write, false, fn)
}

// Fail writes the response of a failed store operation.
func Fail(w http.ResponseWriter, err error) { fail(w, err) }

// Active authorizes action in the session's store and scopes tx to it.
func Active(ctx context.Context, tx pgx.Tx, userID string, s *login.Seller, action access.Action) error {
	_, err := active(ctx, tx, userID, s, action)
	return err
}

// active scopes tx to the session's store, loads the member and checks that
// it holds action somewhere in the store.
func active(ctx context.Context, tx pgx.Tx, userID string, s *login.Seller, action access.Action) (access.Member, error) {
	if s.StoreID == "" || userID == "" {
		return access.Member{}, errNoStore
	}
	err := Scope(ctx, tx, userID, s.OrganizationID, s.StoreID)
	if errors.Is(err, ErrNotMember) {
		// Membership was removed after the switch.
		return access.Member{}, errNoStore
	}
	if err != nil {
		return access.Member{}, err
	}
	m, err := access.Load(ctx, tx, s.OrganizationID, s.StoreID, userID)
	if errors.Is(err, access.ErrNotMember) {
		return m, errNoStore
	}
	if err == nil && !m.Allows(action) {
		err = errForbidden
	}
	return m, err
}

// read loads the scoped store. The WHERE clause repeats what RLS enforces.
func read(ctx context.Context, tx pgx.Tx, organizationID, storeID string) (Settings, error) {
	var x Settings
	err := tx.QueryRow(ctx, `SELECT organization_id::text, id::text, name, slug, time_zone, locale, currency
 FROM tezroq.stores WHERE organization_id = $1::uuid AND id = $2::uuid`, organizationID, storeID).Scan(&x.OrganizationID, &x.StoreID, &x.Name, &x.Slug, &x.TimeZone, &x.Locale, &x.Currency)
	if errors.Is(err, pgx.ErrNoRows) {
		return x, errNoStore
	}
	return x, err
}

func (h Handler) get(w http.ResponseWriter, r *http.Request) {
	h.seller(w, r, false, func(tx pgx.Tx, userID string, s *login.Seller) (any, error) {
		if _, err := active(r.Context(), tx, userID, s, access.StoreRead); err != nil {
			return nil, err
		}
		return read(r.Context(), tx, s.OrganizationID, s.StoreID)
	})
}

func (h Handler) update(w http.ResponseWriter, r *http.Request) {
	var input struct {
		// Expected is the store the client shows. Another tab can switch the
		// session. It never selects a store.
		Expected *string `json:"expected_store_id"`
		Name     *string `json:"name"`
		Slug     *string `json:"slug"`
		TimeZone *string `json:"time_zone"`
		Locale   *string `json:"locale"`
		Currency *string `json:"currency"`
	}
	if err := decode(w, r, &input); err != nil {
		fail(w, err)
		return
	}
	if input.Name != nil {
		*input.Name = strings.TrimSpace(*input.Name)
	}
	for _, c := range []struct {
		value *string
		ok    func(string) bool
		field string
	}{
		{input.Name, validName, "name"},
		{input.Slug, func(v string) bool { return slugPattern.MatchString(v) && !doubleHyphen.MatchString(v) }, "slug"},
		{input.TimeZone, func(v string) bool { return v != "" && len(v) <= 64 }, "time_zone"},
		{input.Locale, func(v string) bool { return locales[v] }, "locale"},
		{input.Currency, currencyPattern.MatchString, "currency"},
	} {
		if c.value != nil && !c.ok(*c.value) {
			fail(w, &api.Error{Status: 422, Code: "INVALID_SETTING", Field: c.field})
			return
		}
	}
	h.seller(w, r, true, func(tx pgx.Tx, userID string, s *login.Seller) (any, error) {
		ctx := r.Context()
		if _, err := active(ctx, tx, userID, s, access.StoreSettingsUpdate); err != nil {
			return nil, err
		}
		if input.Expected != nil && *input.Expected != s.StoreID {
			return nil, errNoStore
		}
		_, err := tx.Exec(ctx, `UPDATE tezroq.stores SET slug = coalesce($1, slug),
 time_zone = coalesce($2, time_zone), locale = coalesce($3, locale), currency = coalesce($4, currency),
 name = coalesce($5, name)
 WHERE organization_id = $6::uuid AND id = $7::uuid`,
			input.Slug, input.TimeZone, input.Locale, input.Currency, input.Name, s.OrganizationID, s.StoreID)
		var pg *pgconn.PgError
		if errors.As(err, &pg) {
			switch {
			case pg.Code == "23505" && pg.ConstraintName == "stores_slug":
				return nil, &api.Error{Status: 409, Code: "SLUG_TAKEN", Field: "slug"}
			case pg.Code == "23514" && pg.ColumnName == "time_zone":
				return nil, &api.Error{Status: 422, Code: "INVALID_SETTING", Field: "time_zone"}
			}
		}
		if err != nil {
			return nil, err
		}
		return read(ctx, tx, s.OrganizationID, s.StoreID)
	})
}

// Branch is a branch of the active store.
type Branch struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

var errBranchNotFound = &api.Error{Status: 404, Code: "BRANCH_NOT_FOUND"}

func (h Handler) branches(w http.ResponseWriter, r *http.Request) {
	h.seller(w, r, false, func(tx pgx.Tx, userID string, s *login.Seller) (any, error) {
		ctx := r.Context()
		m, err := active(ctx, tx, userID, s, access.BranchRead)
		if err != nil {
			return nil, err
		}
		// A branch-scoped member lists only its own branches.
		var scoped []string
		if m.Permissions[access.BranchRead] == access.ScopeBranch {
			scoped = m.BranchList()
		}
		rows, err := tx.Query(ctx, `SELECT id::text, name FROM tezroq.branches
 WHERE organization_id = $1::uuid AND store_id = $2::uuid AND ($3::uuid[] IS NULL OR id = ANY($3::uuid[]))
 ORDER BY name, id LIMIT 200`, s.OrganizationID, s.StoreID, scoped)
		if err != nil {
			return nil, err
		}
		list, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Branch])
		if list == nil {
			list = []Branch{}
		}
		return map[string]any{"branches": list}, err
	})
}

// branch answers 404 for a branch of any other store, in this tenant or not.
func (h Handler) branch(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "branch_id")
	h.seller(w, r, false, func(tx pgx.Tx, userID string, s *login.Seller) (any, error) {
		ctx := r.Context()
		m, err := active(ctx, tx, userID, s, access.BranchRead)
		if err != nil {
			return nil, err
		}
		// A branch outside the member's scope looks the same as a missing one.
		if !uuidPattern.MatchString(id) || !m.Can(access.BranchRead, access.Target{BranchID: id}) {
			return nil, errBranchNotFound
		}
		var b Branch
		err = tx.QueryRow(ctx, `SELECT id::text, name FROM tezroq.branches
 WHERE organization_id = $1::uuid AND store_id = $2::uuid AND id = $3::uuid`, s.OrganizationID, s.StoreID, id).Scan(&b.ID, &b.Name)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errBranchNotFound
		}
		return b, err
	})
}

// dashboard returns the contributing rows so drill-downs share the same snapshot.
func (h Handler) dashboard(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	h.seller(w, r, false, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		if chi.URLParam(r, "store_id") != s.StoreID {
			return nil, errNotFound
		}
		m, err := active(ctx, tx, user, s, access.StoreRead)
		if err != nil {
			return nil, err
		}
		settings, err := read(ctx, tx, s.OrganizationID, s.StoreID)
		if err != nil {
			return nil, err
		}
		buyers := m.Permissions[access.CustomerRead] == access.ScopeStore
		orders := m.Permissions[access.OrderRead] == access.ScopeStore
		finance := m.Permissions[access.FinanceRead] == access.ScopeStore
		stock := m.Permissions[access.InventoryRead] == access.ScopeStore
		rows, err := tx.Query(ctx, `
WITH journal AS (
 SELECT *, (created_at AT TIME ZONE $3::text)::date AS day
 FROM tezroq.journal_entries WHERE organization_id=$1 AND store_id=$2 AND currency=$4 AND $6
), dates AS (SELECT (now() AT TIME ZONE $3::text)::date AS today),
calendar AS (
 SELECT today-n AS day,n AS age FROM dates CROSS JOIN generate_series(0,59) AS g(n)
 WHERE $5 OR $6
), history_money AS (
 SELECT day,sum(amount_minor) FILTER (WHERE kind='handover') AS sales,
 sum(amount_minor) FILTER (WHERE kind='receipt') AS receipts
 FROM journal CROSS JOIN dates WHERE kind IN ('handover','receipt') AND day BETWEEN today-59 AND today GROUP BY day
), history_orders AS (
 SELECT (created_at AT TIME ZONE $3::text)::date AS day,count(*) AS orders
 FROM tezroq.order_history CROSS JOIN dates
 WHERE organization_id=$1 AND store_id=$2 AND $5 AND version=1
 AND created_at >= ((today-59)::timestamp AT TIME ZONE $3::text)
 AND created_at < ((today+1)::timestamp AT TIME ZONE $3::text) GROUP BY 1
), items AS (
 SELECT id,status,total FROM tezroq.orders WHERE organization_id=$1 AND store_id=$2 AND $5 AND currency=$4 AND status NOT IN ('completed','cancelled')
), balances AS (
 SELECT order_id,sum(CASE WHEN kind='refund' THEN -amount_minor ELSE amount_minor END) paid
 FROM journal WHERE kind IN ('receipt','refund','reversal') GROUP BY order_id
), facts(kind,id,value,day,order_id,warehouse_id,variant_id) AS (
SELECT kind,source_id::text,sum(amount_minor)::text,today-day,order_id,NULL::uuid,NULL::uuid FROM journal CROSS JOIN dates
 WHERE kind IN ('handover','receipt') AND day BETWEEN today-1 AND today GROUP BY kind,source_id,order_id,today,day
UNION ALL SELECT 'new',order_id::text,'1',today-(created_at AT TIME ZONE $3::text)::date,order_id,NULL,NULL FROM tezroq.order_history CROSS JOIN dates
 WHERE organization_id=$1 AND store_id=$2 AND $5 AND version=1 AND (created_at AT TIME ZONE $3::text)::date BETWEEN today-1 AND today
UNION ALL SELECT 'tasks',id::text,status,0,id,NULL,NULL FROM items WHERE status IN ('pending','ready')
UNION ALL SELECT 'due',id::text,(total-coalesce(paid,0))::text,0,id,NULL,NULL FROM items LEFT JOIN balances ON order_id=id WHERE $6 AND total>coalesce(paid,0)
UNION ALL SELECT 'low',warehouse_id::text||' / '||variant_id::text,(on_hand-reserved)::text,0,NULL,warehouse_id,variant_id FROM tezroq.stock_balances
 WHERE organization_id=$1 AND store_id=$2 AND $7 AND on_hand-reserved<=1
UNION ALL SELECT 'trend',c.day::text,jsonb_strip_nulls(jsonb_build_object(
 'day',c.day::text,
 'sales_minor',CASE WHEN $6 THEN coalesce(m.sales,0)::text END,
 'receipts_minor',CASE WHEN $6 THEN coalesce(m.receipts,0)::text END,
 'orders',CASE WHEN $5 THEN coalesce(o.orders,0)::text END
 ))::text,c.age,NULL,NULL,NULL FROM calendar c
 LEFT JOIN history_money m USING(day) LEFT JOIN history_orders o USING(day)
)
SELECT f.kind,f.id,f.value,f.day,coalesce(f.order_id::text,''),coalesce(p.id::text,''),
 concat_ws(' · ',p.name,(SELECT string_agg(o,', ' ORDER BY n) FROM unnest(v.combination) WITH ORDINALITY c(o,n) WHERE n%2=0)),
 coalesce(p.unit,''),
 CASE WHEN (SELECT count(*) FROM tezroq.warehouses WHERE organization_id=$1 AND store_id=$2)>1 THEN coalesce(b.name||' › '||w.name,'') ELSE '' END,
 CASE WHEN f.kind='tasks' THEN o.total::text ELSE '' END,made.created_at,
 CASE WHEN f.kind='tasks' AND $8 THEN coalesce(nullif(c.display_name,''),nullif(o.recipient_name,''),o.contact,'') ELSE '' END
FROM facts f
LEFT JOIN tezroq.orders o ON f.kind='tasks' AND (o.organization_id,o.store_id,o.id)=($1,$2,f.order_id)
LEFT JOIN tezroq.order_history made ON (made.organization_id,made.store_id,made.order_id,made.version)=(o.organization_id,o.store_id,o.id,1)
LEFT JOIN tezroq.customer_orders l ON (l.organization_id,l.store_id,l.order_id)=(o.organization_id,o.store_id,o.id)
LEFT JOIN tezroq.customers c ON (c.organization_id,c.id)=(l.organization_id,l.customer_id)
LEFT JOIN tezroq.variants v ON (v.organization_id,v.store_id,v.id)=($1,$2,f.variant_id)
LEFT JOIN tezroq.products p ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id)
LEFT JOIN tezroq.warehouses w ON (w.organization_id,w.store_id,w.id)=($1,$2,f.warehouse_id)
LEFT JOIN tezroq.branches b ON (b.organization_id,b.store_id,b.id)=(w.organization_id,w.store_id,w.branch_id)
ORDER BY f.kind,f.day,p.name,made.created_at,f.id`, s.OrganizationID, s.StoreID, settings.TimeZone, settings.Currency, orders, finance, stock, buyers)
		if err != nil {
			return nil, err
		}
		type item struct {
			Kind, ID, Value string
			Day             int
			// The order or the product behind the row. Empty when the row has none.
			OrderID, ProductID, Name, Unit string
			// Warehouse is set only when the store has several.
			Warehouse string
			// Only a task has these. The customer needs customer.read.
			Total    string
			Created  *time.Time
			Customer string
		}
		items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[item])
		if err != nil {
			return nil, err
		}
		// The daily aggregates and contributing rows come from one statement,
		// so the graph matches today's and yesterday's KPI cards even under writes.
		// The client compares a period with the one before it, so it also gets the
		// 30 days before the trend.
		trend, before := make([]json.RawMessage, 0, 30), make([]json.RawMessage, 0, 30)
		visibleItems := make([]item, 0, len(items))
		for _, row := range items {
			switch {
			case row.Kind != "trend":
				visibleItems = append(visibleItems, row)
			case row.Day < 30:
				trend = append(trend, json.RawMessage(row.Value))
			default:
				before = append(before, json.RawMessage(row.Value))
			}
		}
		return map[string]any{"currency": settings.Currency, "items": visibleItems, "orders": orders, "finance": finance, "stock": stock, "actions": m.Permissions, "trend": trend, "trend_before": before}, nil
	})
}

func (h Handler) salesReport(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	h.seller(w, r, false, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		if chi.URLParam(r, "store_id") != s.StoreID {
			return nil, errNotFound
		}
		m, err := active(ctx, tx, user, s, access.ReportRead)
		if err != nil {
			return nil, err
		}
		for _, a := range []access.Action{access.ReportRead, access.ProductCostRead, access.CustomerRead} {
			if m.Permissions[a] != access.ScopeStore {
				return nil, errForbidden
			}
		}
		q := r.URL.Query()
		day, err := time.Parse(time.DateOnly, q.Get("day"))
		cursor := q.Get("cursor")
		if err != nil || day.Year() == 0 || (cursor != "" && !reportCursor.MatchString(cursor)) {
			return nil, &api.Error{Status: 400, Code: "INVALID_REPORT_FILTER"}
		}
		var result json.RawMessage
		err = tx.QueryRow(ctx, "SELECT tezroq.daily_report($1,$2,$3,$4)", s.OrganizationID, s.StoreID, day, cursor).Scan(&result)
		return result, err
	})
}

// reportDays limits the work of one range report.
const reportDays = 92

// rangeReport adds up the daily reports, so that both reports show the same money.
func (h Handler) rangeReport(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	h.seller(w, r, false, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		if chi.URLParam(r, "store_id") != s.StoreID {
			return nil, errNotFound
		}
		m, err := active(ctx, tx, user, s, access.ReportRead)
		if err != nil {
			return nil, err
		}
		for _, a := range []access.Action{access.ReportRead, access.ProductCostRead, access.CustomerRead} {
			if m.Permissions[a] != access.ScopeStore {
				return nil, errForbidden
			}
		}
		q := r.URL.Query()
		from, err := time.Parse(time.DateOnly, q.Get("from"))
		to, last := time.Parse(time.DateOnly, q.Get("to"))
		if err != nil || last != nil || from.Year() == 0 || to.Before(from) || to.Sub(from) >= reportDays*24*time.Hour {
			return nil, &api.Error{Status: 400, Code: "INVALID_REPORT_FILTER"}
		}
		var result json.RawMessage
		err = tx.QueryRow(ctx, `WITH days AS MATERIALIZED (
 SELECT d::date AS day,tezroq.daily_report($1,$2,d::date)-'customers'-'next_cursor' AS r
 FROM generate_series($3::date,$4::date,interval '1 day') d
), buyers AS (
 SELECT l.customer_id::text AS id,max(c.display_name) AS name,count(*) AS orders,sum(o.total) AS sales
 FROM tezroq.orders o
 JOIN tezroq.stores s ON (s.organization_id,s.id)=(o.organization_id,o.store_id) AND s.currency=o.currency
 JOIN tezroq.order_history h ON (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) AND h.status='completed'
 JOIN tezroq.customer_orders l ON (l.organization_id,l.store_id,l.order_id)=(o.organization_id,o.store_id,o.id)
 JOIN tezroq.customers c ON (c.organization_id,c.id)=(l.organization_id,l.customer_id)
 WHERE o.organization_id=$1 AND o.store_id=$2 AND h.created_at>=$3::date::timestamp AT TIME ZONE s.time_zone
 AND h.created_at<($4::date+1)::timestamp AT TIME ZONE s.time_zone
 GROUP BY l.customer_id ORDER BY sales DESC,l.customer_id LIMIT 10
)
SELECT jsonb_build_object('from',$3::date,'to',$4::date,'currency',max(r->>'currency'),
 'sales_minor',sum((r->>'sales_minor')::numeric)::text,'receipts_minor',sum((r->>'receipts_minor')::numeric)::text,
 'refunds_minor',sum((r->>'refunds_minor')::numeric)::text,'expenses_minor',sum((r->>'expenses_minor')::numeric)::text,
 'cost_minor',sum((r->>'cost_minor')::numeric)::text,'cost_incomplete',bool_or((r->>'cost_incomplete')::boolean),
 'journal_warning',bool_or((r->>'journal_warning')::boolean),
 'days',jsonb_agg(r-'currency'-'cost_incomplete'-'journal_warning' ORDER BY day),
 'customers',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'orders',orders,'sales_minor',sales::text) ORDER BY sales DESC,id),'[]') FROM buyers))
 FROM days`, s.OrganizationID, s.StoreID, from, to).Scan(&result)
		return result, err
	})
}

var reportCursor = regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

type exportCSV string

func (h Handler) export(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	create := r.Method == http.MethodPost
	status := 200
	if create {
		status = 202
	}
	h.SellerStatus(w, r, create, status, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		if chi.URLParam(r, "store_id") != s.StoreID {
			return nil, errNotFound
		}
		m, err := active(ctx, tx, user, s, access.ReportExport)
		if err != nil {
			return nil, err
		}
		for _, a := range []access.Action{access.ReportExport, access.ReportRead, access.FinanceRead} {
			if m.Permissions[a] != access.ScopeStore {
				return nil, errForbidden
			}
		}
		id := chi.URLParam(r, "id")
		if create {
			day, err := time.Parse(time.DateOnly, r.URL.Query().Get("day"))
			if err != nil || day.Year() == 0 {
				return nil, &api.Error{Status: 400, Code: "INVALID_REPORT_FILTER"}
			}
			err = tx.QueryRow(ctx, `INSERT INTO tezroq.sales_exports(organization_id,store_id,requester,business_day)
 VALUES($1,$2,$3,$4) RETURNING id::text`, s.OrganizationID, s.StoreID, user, day).Scan(&id)
			return map[string]string{"id": id, "status": "pending"}, err
		}
		missing := &api.Error{Status: 404, Code: "EXPORT_NOT_FOUND"}
		if !reportCursor.MatchString(id) {
			return nil, missing
		}
		if err = tenant.Actor(ctx, tx, user); err != nil {
			return nil, err
		}
		var data *string
		err = tx.QueryRow(ctx, `SELECT csv FROM tezroq.sales_exports WHERE organization_id=$1 AND store_id=$2 AND requester=$3 AND id=$4`, s.OrganizationID, s.StoreID, user, id).Scan(&data)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, missing
		}
		if err != nil {
			return nil, err
		}
		if strings.HasSuffix(r.URL.Path, "/download") {
			if data == nil {
				return nil, &api.Error{Status: 409, Code: "EXPORT_PENDING"}
			}
			return exportCSV(*data), nil
		}
		state := "pending"
		if data != nil {
			state = "ready"
		}
		return map[string]string{"id": id, "status": state}, nil
	})
}

func (h Handler) sellerTx(r *http.Request, write, reserve bool, fn func(pgx.Tx, string, *login.Seller) (any, error)) (any, error) {
	if write && (h.Origin == "" || r.Header.Get("Origin") != h.Origin) {
		return nil, errOrigin
	}
	cookie, err := r.Cookie("__Host-session")
	if err != nil || cookie.Value == "" {
		return nil, errUnauthorized
	}
	var out any
	// Each JSON decoder bounds its reads. Replay only the consumed prefix on retry.
	var prefix bytes.Buffer
	original := r.Body
	defer func() { r.Body = original }()

	err = transaction.WithinRetryableTx(r.Context(), h.DB, func(tx pgx.Tx) error {
		s, err := login.LockSeller(r.Context(), tx, cookie.Value, reserve)
		if errors.Is(err, pgx.ErrNoRows) {
			return errUnauthorized
		}
		if err != nil {
			return err
		}
		userID, err := login.FindUser(r.Context(), tx, s)
		if err != nil {
			return err
		}
		if err := tenant.Audit(r.Context(), tx, userID, middleware.GetReqID(r.Context())); err != nil {
			return err
		}
		if write && !h.anyStore && s.StoreID != "" {
			frozen, err := Frozen(r.Context(), tx, s.OrganizationID, s.StoreID)
			if err != nil {
				return err
			}
			if frozen {
				return errSuspended
			}
		}
		selected := s
		if write && original != nil {
			replay := bytes.NewReader(prefix.Bytes())
			r.Body = io.NopCloser(io.MultiReader(replay, io.TeeReader(original, &prefix)))
		}
		out, err = fn(tx, userID, &s)
		if err == nil && s != selected {
			return login.SelectStore(r.Context(), tx, cookie.Value, s.OrganizationID, s.StoreID)
		}
		return err
	})
	return out, err
}
