package operator

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// inStore runs fn for a platform admin in the tenant context of the store in
// the path. It returns the organization of the store.
func (h handler) inStore(r *http.Request, write bool, fn func(tx pgx.Tx, org, shop string) error) (string, error) {
	shop := chi.URLParam(r, "id")
	var org *string
	_, err := h.tx(r, write, func(tx pgx.Tx, _ *login.Seller) (any, error) {
		ctx := r.Context()
		if err := tx.QueryRow(ctx, "SELECT tezroq.platform_store_org($1)::text", shop).Scan(&org); err != nil {
			return nil, err
		}
		if org == nil {
			return nil, errNotFound
		}
		if err := tenant.Scope(ctx, tx, *org, shop); err != nil {
			return nil, err
		}
		return nil, fn(tx, *org, shop)
	})
	if err != nil {
		return "", err
	}
	return *org, nil
}

func (h handler) bot(w http.ResponseWriter, r *http.Request) {
	var found *bot.Bot
	_, err := h.inStore(r, false, func(tx pgx.Tx, org, shop string) (err error) {
		found, err = bot.Load(r.Context(), tx, org, shop)
		return err
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, h.bots.View(r.Context(), found))
}

func (h handler) connect(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Token string `json:"token"`
	}
	// Authorize before the request reaches Telegram.
	_, err := h.inStore(r, true, func(pgx.Tx, string, string) error { return nil })
	if err == nil {
		err = decode(r, &input)
	}
	var next bot.Found
	if err == nil {
		next, err = h.bots.Inspect(r.Context(), input.Token)
	}
	var old *bot.Bot
	var org string
	if err == nil {
		org, err = h.inStore(r, true, func(tx pgx.Tx, org, shop string) (err error) {
			old, err = h.bots.Connect(r.Context(), tx, org, shop, next)
			return err
		})
	}
	if err != nil {
		store.Fail(w, err)
		return
	}
	if old != nil {
		h.bots.Release(r.Context(), old)
	}
	h.push(w, r, org)
}

func (h handler) push(w http.ResponseWriter, r *http.Request, org string) {
	b, err := h.bots.Push(r.Context(), org, chi.URLParam(r, "id"))
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, h.bots.View(r.Context(), b))
}

func (h handler) sync(w http.ResponseWriter, r *http.Request) {
	org, err := h.inStore(r, true, func(tx pgx.Tx, org, shop string) error {
		if !h.bots.Enabled() {
			return bot.ErrDisabled
		}
		return bot.Resend(r.Context(), tx, org, shop)
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	h.push(w, r, org)
}

func (h handler) disconnect(w http.ResponseWriter, r *http.Request) {
	var old *bot.Bot
	_, err := h.inStore(r, true, func(tx pgx.Tx, org, shop string) (err error) {
		old, err = bot.Disconnect(r.Context(), tx, org, shop)
		return err
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"bot": nil, "cleaned": old == nil || h.bots.Release(r.Context(), old)})
}
