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
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
)

type message struct {
	Text string `json:"text"`
	Chat struct {
		ID   int64  `json:"id"`
		Type string `json:"type"`
	} `json:"chat"`
	From struct {
		Language string `json:"language_code"`
	} `json:"from"`
}

var start = regexp.MustCompile(`^/start(@\w+)?(\s|$)`)

var errSecret = errors.New("unknown bot or wrong secret")

// welcome serves the bot of a store. It answers only /start in a private chat.
// The answer goes in the response, so Telegram gets no separate request.
func welcome(bots *bot.Service, w http.ResponseWriter, r *http.Request, id int64, secret string) {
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
	m := u.Message
	if m == nil || m.Chat.Type != "private" || m.Chat.ID <= 0 || !start.MatchString(m.Text) {
		w.WriteHeader(200)
		return
	}
	first, name, err := receive(ctx, bots, id, secret, *u.ID)
	if errors.Is(err, errSecret) {
		w.WriteHeader(401)
		return
	}
	if err != nil {
		w.WriteHeader(500)
		return
	}
	if !first {
		w.WriteHeader(200)
		return
	}
	text, button := greeting(b.Texts, name, m.From.Language)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"method": "sendMessage", "chat_id": m.Chat.ID, "text": text,
		"reply_markup": map[string]any{"inline_keyboard": [][]any{{map[string]any{"text": button, "web_app": map[string]string{"url": bots.AppURL(id)}}}}},
	})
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
		tag, err := tx.Exec(ctx, `INSERT INTO tezroq.telegram_updates(bot_id,update_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, id, update)
		if err != nil {
			return err
		}
		first = tag.RowsAffected() == 1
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
