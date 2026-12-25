// Package store lists a seller's stores, switches the active store and
// manages its public slug and local settings.
package store

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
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
	member, err := dbsql.New(tx).IsStoreMember(ctx, dbsql.IsStoreMemberParams{OrganizationID: organizationID, StoreID: storeID, UserID: userID})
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
	return dbsql.New(tx).IsStoreFrozen(ctx, dbsql.IsStoreFrozenParams{OrganizationID: organizationID, StoreID: storeID})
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
	// Setup is "pending" until the owner answers the first questions, then
	// "done". A store that is older than the setup has none.
	Setup string `json:"setup,omitempty"`
	// Launched is false until the first opening of a store that has a setup.
	Launched bool `json:"launched"`
	// Hidden lists the sections that the menu does not show. They still open.
	Hidden []string `json:"hidden_sections,omitempty"`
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
	// Chat tells whether buyers can write to the stores through the bots.
	Chat bool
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
		q := dbsql.New(tx)
		rows, err := q.ListUserStores(ctx, userID)
		if err != nil {
			return nil, err
		}
		for _, x := range rows {
			stores = append(stores, Summary{OrganizationID: x.OrganizationID, StoreID: x.StoreID, Name: x.Name, Slug: x.Slug, Role: x.Role,
				Active: x.OrganizationID == s.OrganizationID && x.StoreID == s.StoreID, Permissions: x.Permissions, SuspendedReason: x.SuspendedReason, Setup: x.Setup, Launched: x.Launched, Hidden: x.HiddenSections})
		}
		out := map[string]any{"stores": stores}
		if platform, err := q.IsPlatformActor(ctx); err != nil || !platform {
			return out, err
		}
		out["platform_path"] = h.Platform
		x, err := q.GetSupportStore(ctx)
		if errors.Is(err, pgx.ErrNoRows) {
			return out, nil
		}
		// A membership has priority over the temporary access.
		if !slices.ContainsFunc(stores, func(own Summary) bool { return own.StoreID == x.StoreID }) {
			out["stores"] = append(stores, Summary{OrganizationID: x.OrganizationID, StoreID: x.StoreID, Name: x.Name, Slug: x.Slug, Role: "owner",
				Active: x.OrganizationID == s.OrganizationID && x.StoreID == s.StoreID, Permissions: x.Permissions, SuspendedReason: x.SuspendedReason, Launched: true, SupportUntil: &x.Until})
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
	x, err := dbsql.New(tx).GetStore(ctx, dbsql.GetStoreParams{OrganizationID: organizationID, ID: storeID})
	if errors.Is(err, pgx.ErrNoRows) {
		return Settings{}, errNoStore
	}
	return Settings(x), err
}

func (h Handler) get(w http.ResponseWriter, r *http.Request) {
	h.seller(w, r, false, func(tx pgx.Tx, userID string, s *login.Seller) (any, error) {
		if _, err := active(r.Context(), tx, userID, s, access.StoreRead); err != nil {
			return nil, err
		}
		return read(r.Context(), tx, s.OrganizationID, s.StoreID)
	})
}

// SetAddress changes the store's public name inside an already authorized,
// scoped and locked store transaction. The database preserves historical
// addresses and rejects changes after a permanent claim.
func SetAddress(ctx context.Context, tx pgx.Tx, org, shop, slug string) error {
	if !slugPattern.MatchString(slug) || doubleHyphen.MatchString(slug) {
		return &api.Error{Status: 422, Code: "INVALID_SETTING", Field: "slug"}
	}
	return dbsql.New(tx).UpdateStore(ctx, dbsql.UpdateStoreParams{OrganizationID: org, ID: shop, Slug: &slug})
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
		err := dbsql.New(tx).UpdateStore(ctx, dbsql.UpdateStoreParams{Slug: input.Slug, TimeZone: input.TimeZone, Locale: input.Locale,
			Currency: input.Currency, Name: input.Name, OrganizationID: s.OrganizationID, ID: s.StoreID})
		var pg *pgconn.PgError
		if errors.As(err, &pg) {
			switch {
			case pg.Code == "23505" && pg.ConstraintName == "stores_slug":
				return nil, &api.Error{Status: 409, Code: "SLUG_TAKEN", Field: "slug"}
			case pg.Code == "23514" && pg.ConstraintName == "store_address_locked":
				return nil, &api.Error{Status: 409, Code: "ADDRESS_LOCKED", Field: "slug"}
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
		rows, err := dbsql.New(tx).ListBranches(ctx, dbsql.ListBranchesParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, Branches: scoped})
		list := make([]Branch, len(rows))
		for i, x := range rows {
			list[i] = Branch(x)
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
		b, err := dbsql.New(tx).GetBranch(ctx, dbsql.GetBranchParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, ID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errBranchNotFound
		}
		return Branch(b), err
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
		rows, err := dbsql.New(tx).GetDashboard(ctx, dbsql.GetDashboardParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, TimeZone: settings.TimeZone, Currency: settings.Currency,
			Orders: orders, Finance: finance, Stock: stock, Buyers: buyers})
		if err != nil {
			return nil, err
		}
		type item struct {
			Kind, ID, Value string
			Day             int32
			// The order or the product behind the row. Empty when the row has none.
			OrderID string
			// OrderNumber is zero when the row has no order.
			OrderNumber           int64
			ProductID, Name, Unit string
			// Warehouse is set only when the store has several.
			Warehouse string
			// Only a task has these. The customer needs customer.read.
			Total    string
			Created  *time.Time
			Customer string
		}
		// The daily aggregates and contributing rows come from one statement,
		// so the graph matches today's and yesterday's KPI cards even under writes.
		// The client compares a period with the one before it, so it also gets the
		// 30 days before the trend.
		trend, before := make([]json.RawMessage, 0, 30), make([]json.RawMessage, 0, 30)
		visibleItems := make([]item, 0, len(rows))
		for _, row := range rows {
			switch {
			case row.Kind != "trend":
				visibleItems = append(visibleItems, item(row))
			case row.Day < 30:
				trend = append(trend, json.RawMessage(row.Value))
			default:
				before = append(before, json.RawMessage(row.Value))
			}
		}
		// Store-wide KPI access is unchanged. The work queue is separately
		// scoped to an employee's branches or own delivery assignment.
		scopedOrders := m.Can(access.OrderRead, access.Target{})
		branches := m.BranchList()
		if m.Permissions[access.OrderRead] == access.ScopeStore {
			branches = nil
		}
		work, err := dbsql.New(tx).GetWorkQueue(ctx, dbsql.GetWorkQueueParams{
			OrganizationID: s.OrganizationID, StoreID: s.StoreID, ActorID: user,
			Orders: scopedOrders, Branches: branches,
			Updates:   m.Can(access.OrderUpdate, access.Target{}),
			Finance:   m.Permissions[access.FinanceRecord] == access.ScopeStore,
			Inventory: m.Can(access.InventoryAdjust, access.Target{}),
			Chat:      m.Permissions[access.ChatRead] == access.ScopeStore,
			Courier:   m.Permissions[access.DeliveryRead] == access.ScopeAssigned,
		})
		if err != nil {
			return nil, err
		}
		out := map[string]any{"currency": settings.Currency, "items": visibleItems, "orders": orders, "finance": finance, "stock": stock, "actions": m.Permissions, "trend": trend, "trend_before": before, "work": work}
		if orders {
			hasOrders, err := dbsql.New(tx).HasStoreOrders(ctx, dbsql.HasStoreOrdersParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID})
			if err != nil {
				return nil, err
			}
			out["has_orders"] = hasOrders
		}
		return out, nil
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
		return dbsql.New(tx).GetDailyReport(ctx, dbsql.GetDailyReportParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, Day: day, Cursor: cursor})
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
		return dbsql.New(tx).GetRangeReport(ctx, dbsql.GetRangeReportParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, FirstDay: from, LastDay: to})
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
			id, err := dbsql.New(tx).CreateSalesExport(ctx, dbsql.CreateSalesExportParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, Requester: user, BusinessDay: day})
			return map[string]string{"id": id, "status": "pending"}, err
		}
		missing := &api.Error{Status: 404, Code: "EXPORT_NOT_FOUND"}
		if !reportCursor.MatchString(id) {
			return nil, missing
		}
		if err = tenant.Actor(ctx, tx, user); err != nil {
			return nil, err
		}
		data, err := dbsql.New(tx).GetSalesExport(ctx, dbsql.GetSalesExportParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID, Requester: user, ID: id})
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
		if err := checkOpening(r, tx, userID, s); err != nil {
			return err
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
