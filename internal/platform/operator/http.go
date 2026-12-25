package operator

import (
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

var (
	uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	periods     = map[string]int{"today": 1, "7d": 7, "30d": 30}
	sorts       = []string{"sales", "new", "last_order", "name"}
	states      = []string{"", "active", "suspended"}

	errNotFound = &api.Error{Status: 404, Code: "NOT_FOUND"}
)

func invalid(field string) error {
	return &api.Error{Status: 422, Code: "INVALID_FIELD", Field: field}
}

type handler struct {
	stores store.Handler
	// admin is the path of the admin panel, where an opened store continues.
	admin string
	bots  *bot.Service
}

// Register mounts the routes of platform admins. Everyone else gets 404.
func Register(r chi.Router, stores store.Handler, admin string, bots *bot.Service) {
	h := handler{stores.AnyStore(), admin, bots}
	r.Route("/api/v1/platform", func(r chi.Router) {
		r.Get("/overview", h.overview)
		r.Get("/stores", h.list)
		r.Get("/stores/{id}", h.store)
		r.Patch("/stores/{id}/limits", h.limits)
		r.Post("/stores/{id}/suspend", h.suspend)
		r.Post("/stores/{id}/resume", h.resume)
		r.Post("/stores/{id}/access", h.open)
		r.Delete("/access", h.close)
		r.Get("/stores/{id}/bot", h.bot)
		r.Put("/stores/{id}/bot", h.connect)
		r.Post("/stores/{id}/bot/preview", h.preview)
		r.Post("/stores/{id}/bot/sync", h.sync)
		r.Delete("/stores/{id}/bot", h.disconnect)
		h.registerPlans(r)
	})
}

// run answers 404 before fn for a user who is not a platform admin. The
// database functions repeat this check.
func (h handler) run(w http.ResponseWriter, r *http.Request, write bool, fn func(pgx.Tx, *login.Seller) (any, error)) {
	out, err := h.tx(r, write, fn)
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, out)
}

func (h handler) tx(r *http.Request, write bool, fn func(pgx.Tx, *login.Seller) (any, error)) (any, error) {
	return h.stores.SellerTx(r, write, func(tx pgx.Tx, _ string, s *login.Seller) (any, error) {
		var ok bool
		if err := tx.QueryRow(r.Context(), "SELECT tezroq.platform_actor()").Scan(&ok); err != nil {
			return nil, err
		}
		if id := chi.URLParam(r, "id"); !ok || id != "" && !uuidPattern.MatchString(id) {
			return nil, errNotFound
		}
		return fn(tx, s)
	})
}

func (h handler) overview(w http.ResponseWriter, r *http.Request) {
	h.run(w, r, false, func(tx pgx.Tx, _ *login.Seller) (any, error) {
		days, ok := periods[r.URL.Query().Get("period")]
		if !ok {
			return nil, invalid("period")
		}
		var out json.RawMessage
		err := tx.QueryRow(r.Context(), "SELECT tezroq.platform_overview($1)", days).Scan(&out)
		return out, err
	})
}

func (h handler) list(w http.ResponseWriter, r *http.Request) {
	h.run(w, r, false, func(tx pgx.Tx, _ *login.Seller) (any, error) {
		q := r.URL.Query()
		search, state, sort, limit := strings.TrimSpace(q.Get("q")), q.Get("state"), q.Get("sort"), 25
		if sort == "" {
			sort = "sales"
		}
		if q.Has("limit") {
			limit, _ = strconv.Atoi(q.Get("limit"))
		}
		var after *string
		if cursor := q.Get("cursor"); cursor != "" {
			after = &cursor
		}
		switch {
		case len(search) > 200 || !utf8.ValidString(search) || strings.ContainsRune(search, 0):
			return nil, invalid("q")
		case !slices.Contains(states, state):
			return nil, invalid("state")
		case !slices.Contains(sorts, sort):
			return nil, invalid("sort")
		case limit < 1 || limit > 100:
			return nil, invalid("limit")
		case after != nil && !uuidPattern.MatchString(*after):
			return nil, invalid("cursor")
		}
		var out json.RawMessage
		err := tx.QueryRow(r.Context(), "SELECT tezroq.platform_stores($1,$2,$3,$4,$5)", search, state, sort, after, limit).Scan(&out)
		return out, err
	})
}

func (h handler) store(w http.ResponseWriter, r *http.Request) {
	h.run(w, r, false, func(tx pgx.Tx, _ *login.Seller) (any, error) { return read(r, tx) })
}

func read(r *http.Request, tx pgx.Tx) (any, error) {
	var out json.RawMessage
	err := tx.QueryRow(r.Context(), "SELECT tezroq.platform_store($1)", chi.URLParam(r, "id")).Scan(&out)
	if err == nil && out == nil {
		err = errNotFound
	}
	return out, err
}

func decode(r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 4096))
	dec.DisallowUnknownFields()
	if dec.Decode(v) != nil || dec.Decode(new(any)) != io.EOF {
		return &api.Error{Status: 400, Code: "INVALID_JSON"}
	}
	return nil
}

// change updates the store and returns its new state.
func (h handler) change(w http.ResponseWriter, r *http.Request, prepare func() (map[string]any, error)) {
	h.run(w, r, true, func(tx pgx.Tx, _ *login.Seller) (any, error) {
		change, err := prepare()
		if err != nil {
			return nil, err
		}
		var found bool
		if err := tx.QueryRow(r.Context(), "SELECT tezroq.platform_change($1,$2)", chi.URLParam(r, "id"), change).Scan(&found); err != nil {
			return nil, err
		}
		if !found {
			return nil, errNotFound
		}
		return read(r, tx)
	})
}

// limits replaces both limits. A null limit means unlimited.
func (h handler) limits(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, func() (map[string]any, error) {
		var input struct {
			Total   json.RawMessage `json:"product_limit"`
			Monthly json.RawMessage `json:"monthly_product_limit"`
		}
		if err := decode(r, &input); err != nil {
			return nil, err
		}
		out := map[string]any{}
		for name, raw := range map[string]json.RawMessage{"product_limit": input.Total, "monthly_product_limit": input.Monthly} {
			var limit *int64
			// A missing field must not remove a limit.
			if raw == nil || json.Unmarshal(raw, &limit) != nil || limit != nil && (*limit < 0 || *limit > 1_000_000) {
				return nil, invalid(name)
			}
			out[name] = limit
		}
		return out, nil
	})
}

// cause returns the mandatory reason of a change.
func cause(text string) (string, error) {
	text = strings.TrimSpace(text)
	if text == "" || utf8.RuneCountInString(text) > 500 || strings.ContainsRune(text, 0) {
		return "", invalid("reason")
	}
	return text, nil
}

func (h handler) suspend(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, func() (map[string]any, error) {
		var input struct {
			Reason string `json:"reason"`
		}
		if err := decode(r, &input); err != nil {
			return nil, err
		}
		reason, err := cause(input.Reason)
		if err != nil {
			return nil, err
		}
		return map[string]any{"suspended_reason": reason}, nil
	})
}

func (h handler) resume(w http.ResponseWriter, r *http.Request) {
	h.change(w, r, func() (map[string]any, error) { return map[string]any{"suspended_reason": nil}, nil })
}

// open starts one hour of owner access and makes the store active in this session.
func (h handler) open(w http.ResponseWriter, r *http.Request) {
	h.run(w, r, true, func(tx pgx.Tx, s *login.Seller) (any, error) {
		id := chi.URLParam(r, "id")
		var org *string
		var until *time.Time
		err := tx.QueryRow(r.Context(), "SELECT org::text,until FROM tezroq.open_support($1)", id).Scan(&org, &until)
		if err != nil {
			return nil, err
		}
		if org == nil || until == nil {
			return nil, errNotFound
		}
		s.OrganizationID, s.StoreID = *org, id
		return map[string]any{"store_id": id, "until": until, "admin_path": h.admin}, nil
	})
}

func (h handler) close(w http.ResponseWriter, r *http.Request) {
	h.run(w, r, true, func(tx pgx.Tx, _ *login.Seller) (any, error) {
		_, err := tx.Exec(r.Context(), "SELECT tezroq.close_support()")
		return map[string]string{"status": "closed"}, err
	})
}
