package webhook

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
)

type message struct {
	ID             int64 `json:"message_id"`
	Date           int64 `json:"date"`
	ManagedCreated *struct {
		Bot struct {
			ID       int64  `json:"id"`
			IsBot    bool   `json:"is_bot"`
			Username string `json:"username"`
		} `json:"bot"`
		// Not currently documented in ManagedBotCreated; validate if supplied.
		RequestID int32 `json:"request_id"`
	} `json:"managed_bot_created"`
	Text    string `json:"text"`
	Caption string `json:"caption"`
	// Photo lists the sizes of one photo.
	Photo []struct {
		File   string `json:"file_id"`
		Size   int64  `json:"file_size"`
		Width  int    `json:"width"`
		Height int    `json:"height"`
	} `json:"photo"`
	Reply *struct {
		ID int64 `json:"message_id"`
	} `json:"reply_to_message"`
	Chat struct {
		ID   int64  `json:"id"`
		Type string `json:"type"`
	} `json:"chat"`
	From struct {
		ID       int64  `json:"id"`
		IsBot    bool   `json:"is_bot"`
		Language string `json:"language_code"`
		First    string `json:"first_name"`
		Last     string `json:"last_name"`
	} `json:"from"`
	Contact *struct {
		Phone string `json:"phone_number"`
		User  int64  `json:"user_id"`
	} `json:"contact"`
	Forwarded json.RawMessage `json:"forward_origin"`
}

var start = regexp.MustCompile(`^/start(@\w+)?(\s|$)`)

var errSecret = errors.New("unknown bot or wrong secret")

// welcome serves the bot of a store. Without buyer chats it answers only
// /start in a private chat. The answer goes in the response, so Telegram gets
// no separate request.
func welcome(bots *bot.Service, chats *chat.Service, limit *flood, w http.ResponseWriter, r *http.Request, id int64, secret string) {
	ctx := r.Context()
	var b *bot.Bot
	err := pgx.BeginFunc(ctx, bots.DB, func(tx pgx.Tx) (err error) {
		b, err = bot.Find(ctx, tx, id)
		return err
	})
	if err != nil {
		w.WriteHeader(500)
		return
	}
	if b == nil || !bots.Webhook(b, secret) {
		w.WriteHeader(401)
		return
	}
	u, ok := read(w, r)
	if !ok {
		w.WriteHeader(400)
		return
	}
	// The management proof is not a buyer message even if it is pasted
	// into the wrong store bot.
	if u.managedMessage() {
		w.WriteHeader(http.StatusOK)
		return
	}
	if u.shares() {
		finish(w, share(ctx, bots.DB, limit, u, id, func(tx pgx.Tx) error {
			// The bot can change between the first check and this transaction.
			b, err := bot.Find(ctx, tx, id)
			if err == nil && (b == nil || !bots.Webhook(b, secret)) {
				err = errSecret
			}
			return err
		}))
		return
	}
	if code := u.trial(); code != "" {
		testStore(bots, limit, w, r, u, id, secret, code)
		return
	}
	if chats.Enabled() {
		var name string
		v := conversation{pool: bots.DB, bots: bots, chats: chats, flood: limit, number: id}
		v.admit = func(ctx context.Context, tx pgx.Tx, c *chat.Sender) error {
			// The bot can change between the first check and this transaction.
			if b, err = bot.Find(ctx, tx, id); err != nil {
				return err
			}
			if b == nil || !bots.Webhook(b, secret) {
				return errSecret
			}
			c.Org, c.Shop = b.Store()
			return tx.QueryRow(ctx, "SELECT name FROM tezroq.stores WHERE organization_id=$1 AND id=$2", c.Org, c.Shop).Scan(&name)
		}
		v.greet = func(language string) map[string]any {
			text, button := greeting(b.Texts, name, language, true)
			return map[string]any{"text": text, "reply_markup": appButton(bots, id, button)}
		}
		finish(w, v.serve(w, r, u))
		return
	}
	m := u.Message
	if m == nil || m.Chat.Type != "private" || m.Chat.ID <= 0 || !start.MatchString(m.Text) {
		w.WriteHeader(200)
		return
	}
	first, name, err := receive(ctx, bots, id, secret, *u.ID, nil)
	if err != nil || !first {
		finish(w, err)
		return
	}
	text, button := greeting(b.Texts, name, m.From.Language, false)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"method": "sendMessage", "chat_id": m.Chat.ID, "text": text,
		"reply_markup": appButton(bots, id, button),
	})
}

// trial returns the code of a test link that the sender opened in a private chat.
func (u update) trial() string {
	if id, _ := u.sender(); id <= 0 || u.Message == nil {
		return ""
	}
	if match := payload.FindStringSubmatch(u.Message.Text); match != nil {
		if code, ok := strings.CutPrefix(match[1], bot.TrialPrefix); ok {
			return code
		}
	}
	return ""
}

// testStore makes the sender a tester of the store. Only the owner creates the
// link, and it works once.
func testStore(bots *bot.Service, limit *flood, w http.ResponseWriter, r *http.Request, u update, id int64, secret, code string) {
	ctx, m := r.Context(), u.Message
	if ok, _ := limit.admit(id, m.From.ID, time.Now()); !ok {
		return
	}
	var accepted bool
	first, _, err := receive(ctx, bots, id, secret, *u.ID, func(tx pgx.Tx, b *bot.Bot) (err error) {
		accepted, err = bot.AcceptTester(ctx, tx, b, code, m.From.ID, strings.TrimSpace(m.From.First+" "+m.From.Last))
		return err
	})
	if err != nil || !first {
		finish(w, err)
		return
	}
	text, button := trialAnswer(m.From.Language, accepted)
	out := map[string]any{"method": "sendMessage", "chat_id": m.Chat.ID, "text": text}
	if accepted {
		out["reply_markup"] = appButton(bots, id, button)
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out)
}

func trialAnswer(language string, accepted bool) (text, button string) {
	russian := strings.HasPrefix(language, "ru")
	switch {
	case accepted && russian:
		return "Тестовый режим включён на 24 часа. Откройте магазин и оформите заказ, как покупатель. Настоящий заказ не создаётся, деньги и остатки не меняются.", "Открыть магазин"
	case accepted:
		return "Sinov rejimi 24 soatga yoqildi. Do‘konni oching va xaridor kabi buyurtma bering. Haqiqiy buyurtma yaratilmaydi, pul va qoldiq o‘zgarmaydi.", "Do‘konni ochish"
	case russian:
		return "Ссылка для теста уже использована или устарела. Создайте новую в панели магазина.", ""
	}
	return "Sinov havolasi ishlatilgan yoki muddati o‘tgan. Do‘kon panelida yangisini yarating.", ""
}

// finish writes the status of an update without an answer.
func finish(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errSecret):
		w.WriteHeader(401)
	case err != nil:
		w.WriteHeader(500)
	}
}

// receive records the update. It returns false for a repeated one. It runs
// next, if any, only for a new update of the connected bot.
func receive(ctx context.Context, bots *bot.Service, id int64, secret string, update int64, next func(pgx.Tx, *bot.Bot) error) (first bool, name string, err error) {
	err = transaction.WithinRetryableTx(ctx, bots.DB, func(tx pgx.Tx) error {
		b, err := bot.Find(ctx, tx, id)
		if err != nil {
			return err
		}
		if b == nil || !bots.Webhook(b, secret) {
			return errSecret
		}
		if first, err = record(ctx, tx, id, update); err != nil {
			return err
		}
		if first && next != nil {
			if err = next(tx, b); err != nil {
				return err
			}
		}
		org, shop := b.Store()
		return tx.QueryRow(ctx, "SELECT name FROM tezroq.stores WHERE organization_id=$1 AND id=$2", org, shop).Scan(&name)
	})
	return first, name, err
}

func greeting(t bot.Texts, store, language string, chat bool) (text, button string) {
	if strings.HasPrefix(language, "ru") {
		button = "Открыть магазин"
		if text = t.WelcomeRu; text == "" {
			text = t.WelcomeUz
		}
		if text == "" {
			text = bot.Greeting(store, true, chat)
		}
		return text, button
	}
	if text = t.WelcomeUz; text == "" {
		text = bot.Greeting(store, false, chat)
	}
	return text, "Do‘konni ochish"
}
