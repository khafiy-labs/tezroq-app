package bot

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// registerOwner mounts the routes that only the owner of the store can use.
func (h handler) registerOwner(r chi.Router) {
	const path = "/api/v1/stores/{store_id}/bot"
	slots := api.NewLimiter(8)
	r.Post(path+"/preview", slots.Wrap("bot-owner", "BOTS_BUSY", h.preview))
	r.Put(path, slots.Wrap("bot-owner", "BOTS_BUSY", h.connect))
	r.Delete(path, slots.Wrap("bot-owner", "BOTS_BUSY", h.disconnect))
	r.Get(path+"/test", h.trial)
	r.Post(path+"/test", h.startTrial)
	r.Delete(path+"/test", h.endTrial)
	r.Post(path+"/test/orders/{id}", slots.Wrap("bot-owner", "BOTS_BUSY", h.advanceTrial))
	h.registerManaged(r, path)
}

// owner authorizes the owner of the store and runs fn in its tenant context.
func (h handler) owner(r *http.Request, write bool, fn func(tx pgx.Tx, user, org, shop string) error) error {
	return h.seller(r, write, access.StoreBotManage, func(tx pgx.Tx, user string, s *login.Seller) error {
		return fn(tx, user, s.OrganizationID, s.StoreID)
	})
}

// inspect authorizes the request before it reaches Telegram.
func (h handler) inspect(r *http.Request, input any, token *string) (Found, error) {
	if err := h.owner(r, true, func(pgx.Tx, string, string, string) error { return nil }); err != nil {
		return Found{}, err
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<12))
	dec.DisallowUnknownFields()
	if dec.Decode(input) != nil || dec.Decode(new(any)) != io.EOF {
		return Found{}, &api.Error{Status: 400, Code: "INVALID_JSON"}
	}
	return h.Inspect(r.Context(), *token)
}

// preview changes nothing in Telegram or in the store.
func (h handler) preview(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Token string `json:"token"`
	}
	found, err := h.inspect(r, &input, &input.Token)
	var out *Preview
	if err == nil {
		err = h.owner(r, true, func(tx pgx.Tx, _, org, shop string) (err error) {
			out, err = h.Preview(r.Context(), tx, org, shop, found)
			return err
		})
	}
	if err != nil {
		store.Fail(w, err)
		return
	}
	out.Sign(r.Context(), h.Media)
	h.PreviewPhoto(r.Context(), found, out)
	api.JSON(w, http.StatusOK, out)
}

func (h handler) connect(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Token string `json:"token"`
		Texts bool   `json:"texts"`
		Photo bool   `json:"photo"`
		// Revision confirms exactly the state that the preview showed.
		Revision string `json:"revision"`
	}
	next, err := h.inspect(r, &input, &input.Token)
	var old, b *Bot
	var org, shop string
	if err == nil {
		err = h.owner(r, true, func(tx pgx.Tx, _, o, s string) (err error) {
			org, shop = o, s
			setup, e := dbsql.New(tx).GetStoreSetup(r.Context(), dbsql.GetStoreSetupParams{OrganizationID: o, StoreID: s})
			if e != nil && !errors.Is(e, pgx.ErrNoRows) {
				return e
			}
			if e == nil && setup.LaunchedAt == nil && input.Revision == "" {
				return errInUse
			}
			old, err = h.Connect(r.Context(), tx, org, shop, next, Choice{Texts: input.Texts, Photo: input.Photo, Confirm: input.Revision != "", Revision: input.Revision})
			return err
		})
	}
	if err == nil {
		if old != nil {
			h.Release(r.Context(), old)
		}
		b, err = h.Push(r.Context(), org, shop, true)
	}
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, h.View(r.Context(), b))
}

// disconnect keeps the store, its settings and its products.
func (h handler) disconnect(w http.ResponseWriter, r *http.Request) {
	var old *Bot
	err := h.owner(r, true, func(tx pgx.Tx, _, org, shop string) (err error) {
		old, err = Disconnect(r.Context(), tx, org, shop)
		return err
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	out := h.View(r.Context(), nil)
	out["cleaned"] = old == nil || h.Release(r.Context(), old)
	api.JSON(w, http.StatusOK, out)
}
