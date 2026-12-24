package chat

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

type handler struct {
	*Service
	stores store.Handler
}

// Register mounts the routes of the Mini App and of the seller admin.
func Register(r chi.Router, stores store.Handler, chats *Service) {
	h := handler{chats, stores}
	slots := api.NewLimiter(64)
	r.Get("/api/v1/shop/{slug}/me/chat", slots.Wrap("chat", "RATE_LIMITED", h.state))
	r.Post("/api/v1/shop/{slug}/me/chat", slots.Wrap("chat", "RATE_LIMITED", h.link))
	r.Get("/api/v1/stores/{store_id}/orders/{id}/chat", slots.Wrap("chat", "RATE_LIMITED", h.order))
	r.Post("/api/v1/stores/{store_id}/orders/{id}/chat/check", api.NewLimiter(8).Wrap("chat", "RATE_LIMITED", h.check))
}

// States of a chat. None of them says that the buyer read a message.
const (
	stateNoTelegram = "no_telegram"
	stateNotStarted = "not_started"
	stateLinked     = "linked"
	stateBlocked    = "blocked"
)

var errDisabled = &api.Error{Status: 409, Code: "CHAT_DISABLED"}

// buyer runs fn for the Mini App session in the store of the path.
func (h handler) buyer(r *http.Request, fn func(tx pgx.Tx, shop store.Shop, telegram string, id int64) error) error {
	if c, err := r.Cookie("__Host-session"); err != nil || c.Value == "" {
		return bot.ErrBuyer
	}
	return transaction.WithinRetryableTx(r.Context(), h.stores.DB, func(tx pgx.Tx) error {
		shop, session, err := bot.Visit(r, tx, chi.URLParam(r, "slug"))
		if errors.Is(err, pgx.ErrNoRows) {
			return &api.Error{Status: 404, Code: "NOT_FOUND"}
		}
		if err != nil {
			return err
		}
		// The buyer continues in the bot that opened the Mini App.
		id := session.Bot
		if id == 0 {
			id = h.shared()
		}
		return fn(tx, shop, session.Telegram, id)
	})
}

func (h handler) state(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{"enabled": false, "state": stateNotStarted}
	if h.Enabled() {
		err := h.buyer(r, func(tx pgx.Tx, shop store.Shop, telegram string, id int64) error {
			out["enabled"] = id != 0
			var blocked bool
			err := tx.QueryRow(r.Context(), "SELECT blocked_at IS NOT NULL FROM tezroq.buyer_chats WHERE organization_id=$1 AND store_id=$2 AND bot_id=$3 AND telegram_id=$4",
				shop.OrganizationID, shop.StoreID, id, telegram).Scan(&blocked)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			out["state"] = reach(blocked)
			return err
		})
		if err != nil {
			store.Fail(w, err)
			return
		}
	}
	api.JSON(w, http.StatusOK, out)
}

func reach(blocked bool) string {
	if blocked {
		return stateBlocked
	}
	return stateLinked
}

// link returns the address that opens the bot. Telegram sends the token back
// with /start, and only from the account of this session.
func (h handler) link(w http.ResponseWriter, r *http.Request) {
	if h.stores.Origin == "" || r.Header.Get("Origin") != h.stores.Origin {
		store.Fail(w, &api.Error{Status: 403, Code: "INVALID_ORIGIN"})
		return
	}
	var input struct {
		Order string `json:"order_id"`
	}
	d := json.NewDecoder(io.LimitReader(r.Body, 1<<10))
	d.DisallowUnknownFields()
	if d.Decode(&input) != nil || d.Decode(new(any)) != io.EOF {
		store.Fail(w, &api.Error{Status: 400, Code: "INVALID_JSON"})
		return
	}
	if !h.Enabled() {
		store.Fail(w, errDisabled)
		return
	}
	ctx := r.Context()
	var token, username string
	var until time.Time
	err := h.buyer(r, func(tx pgx.Tx, shop store.Shop, telegram string, id int64) (err error) {
		if id == 0 {
			return errDisabled
		}
		username = ""
		if id != h.shared() {
			b, err := bot.Load(ctx, tx, shop.OrganizationID, shop.StoreID)
			if err != nil {
				return err
			}
			if b == nil {
				return bot.ErrNotFound
			}
			username = b.Username
		}
		token, until, err = issue(ctx, tx, shop.OrganizationID, shop.StoreID, telegram, id, input.Order)
		return err
	})
	if err == nil && username == "" {
		username, err = h.sharedName(ctx)
	}
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusCreated, map[string]any{"url": "https://t.me/" + username + "?start=" + token, "expires_at": until})
}

// target is the chat with the buyer of one order.
type target struct {
	org, shop, telegram, state string
	bot                        int64
}

// seller finds the chat of the order in the path. The member needs the order
// and the contacts of its buyer.
func (h handler) seller(r *http.Request, write bool) (t target, err error) {
	ctx := r.Context()
	missing := &api.Error{Status: 404, Code: "ORDER_NOT_FOUND"}
	_, err = h.stores.SellerTx(r, write, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		if chi.URLParam(r, "store_id") != s.StoreID {
			return nil, &api.Error{Status: 404, Code: "STORE_NOT_FOUND"}
		}
		if err := store.Active(ctx, tx, user, s, access.CustomerRead); err != nil {
			return nil, err
		}
		m, err := access.Load(ctx, tx, s.OrganizationID, s.StoreID, user)
		if err != nil {
			return nil, err
		}
		t = target{org: s.OrganizationID, shop: s.StoreID, state: stateNoTelegram}
		var branch, assignee string
		err = tx.QueryRow(ctx, `SELECT coalesce(o.branch_id::text,''),coalesce(b.telegram_id,''),
 coalesce((SELECT assignee::text FROM tezroq.order_history h WHERE (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) ORDER BY version DESC LIMIT 1),'')
 FROM tezroq.orders o LEFT JOIN tezroq.buyers b ON (b.organization_id,b.user_id)=(o.organization_id,o.actor_id)
 WHERE o.organization_id=$1 AND o.store_id=$2 AND o.id::text=$3`, t.org, t.shop, chi.URLParam(r, "id")).Scan(&branch, &t.telegram, &assignee)
		if errors.Is(err, pgx.ErrNoRows) || err == nil && (branch == "" || !m.Can(access.OrderRead, access.Target{BranchID: branch, AssigneeID: assignee})) {
			return nil, missing
		}
		if err != nil || t.telegram == "" {
			return nil, err
		}
		t.state = stateNotStarted
		var blocked bool
		// A chat with a disconnected bot cannot take a message.
		err = tx.QueryRow(ctx, `SELECT c.bot_id,c.blocked_at IS NOT NULL FROM tezroq.buyer_chats c
 WHERE c.organization_id=$1 AND c.store_id=$2 AND c.telegram_id=$3 AND (c.bot_id=$4 OR EXISTS
 (SELECT FROM tezroq.store_bots s WHERE (s.organization_id,s.store_id,s.bot_id)=(c.organization_id,c.store_id,c.bot_id)))
 ORDER BY c.blocked_at IS NOT NULL,c.linked_at DESC LIMIT 1`, t.org, t.shop, t.telegram, h.shared()).Scan(&t.bot, &blocked)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		t.state = reach(blocked)
		return nil, err
	})
	return t, err
}

func (h handler) order(w http.ResponseWriter, r *http.Request) {
	if !h.Enabled() {
		api.JSON(w, http.StatusOK, map[string]any{"enabled": false, "state": stateNotStarted})
		return
	}
	t, err := h.seller(r, false)
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"enabled": true, "state": t.state})
}

// check asks Telegram whether the bot can write to the buyer now. The buyer
// gets no message.
func (h handler) check(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	t, err := h.seller(r, true)
	if err == nil && !h.Enabled() {
		err = errDisabled
	}
	if err == nil && t.bot == 0 {
		err = &api.Error{Status: 409, Code: "CHAT_NOT_STARTED"}
	}
	var code string
	if err == nil {
		code, err = h.probe(ctx, &t)
	}
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"state": t.state, "sent": code == "", "error": code})
}

// probe returns an empty code only when Telegram accepted the call.
func (h handler) probe(ctx context.Context, t *target) (string, error) {
	token := h.Token
	if t.bot != h.shared() {
		var b *bot.Bot
		if err := h.scoped(ctx, t, func(tx pgx.Tx) (err error) {
			b, err = bot.Load(ctx, tx, t.org, t.shop)
			return err
		}); err != nil {
			return "", err
		}
		if b == nil || b.Number() != t.bot {
			return "", bot.ErrNotFound
		}
		var err error
		if token, err = h.Bots.Token(b); err != nil {
			return "", err
		}
	}
	id, err := strconv.ParseInt(t.telegram, 10, 64)
	if err != nil {
		return "", err
	}
	err = h.client(token).Typing(ctx, id)
	code := failure(err)
	if code != "" && code != "BOT_BLOCKED" {
		return code, nil
	}
	t.state = reach(code != "")
	ctx = context.WithoutCancel(ctx)
	return code, h.scoped(ctx, t, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE tezroq.buyer_chats SET blocked_at=CASE WHEN $5 THEN coalesce(blocked_at,now()) END
 WHERE organization_id=$1 AND store_id=$2 AND bot_id=$3 AND telegram_id=$4`, t.org, t.shop, t.bot, t.telegram, code != "")
		return err
	})
}

func (h handler) scoped(ctx context.Context, t *target, fn func(pgx.Tx) error) error {
	return transaction.WithinRetryableTx(ctx, h.stores.DB, func(tx pgx.Tx) error {
		if err := tenant.Scope(ctx, tx, t.org, t.shop); err != nil {
			return err
		}
		return fn(tx)
	})
}

func failure(err error) string {
	if err == nil {
		return ""
	}
	var e *integrations.BotError
	if errors.As(err, &e) {
		switch e.Kind {
		case integrations.BotBlocked:
			return "BOT_BLOCKED"
		case integrations.BotUnauthorized:
			return "BOT_TOKEN_REVOKED"
		case integrations.BotLimited:
			return "BOT_RATE_LIMITED"
		case integrations.BotRejected:
			return "BOT_REJECTED"
		}
	}
	return "BOT_UNAVAILABLE"
}
