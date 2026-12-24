package webhook

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
)

type message struct {
	ID      int64  `json:"message_id"`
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
			text, button := greeting(b.Texts, name, language)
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
	first, name, err := receive(ctx, bots, id, secret, *u.ID)
	if err != nil || !first {
		finish(w, err)
		return
	}
	text, button := greeting(b.Texts, name, m.From.Language)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"method": "sendMessage", "chat_id": m.Chat.ID, "text": text,
		"reply_markup": appButton(bots, id, button),
	})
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

// receive records the update. It returns false for a repeated one.
func receive(ctx context.Context, bots *bot.Service, id int64, secret string, update int64) (first bool, name string, err error) {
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
		org, shop := b.Store()
		return tx.QueryRow(ctx, "SELECT name FROM tezroq.stores WHERE organization_id=$1 AND id=$2", org, shop).Scan(&name)
	})
	return first, name, err
}

func greeting(t bot.Texts, store, language string) (text, button string) {
	if strings.HasPrefix(language, "ru") {
		button = "Открыть магазин"
		if text = t.WelcomeRu; text == "" {
			text = t.WelcomeUz
		}
		if text == "" {
			text = "Здравствуйте! Добро пожаловать в магазин «" + store + "»."
		}
		return text, button
	}
	if text = t.WelcomeUz; text == "" {
		text = "Assalomu alaykum! " + store + " do‘koniga xush kelibsiz."
	}
	return text, "Do‘konni ochish"
}
