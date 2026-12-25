package webhook

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// maxUpdates limits the messages and button presses of one account per bot and minute.
const maxUpdates = 20

// flood counts updates in one API process. It forgets everything each minute,
// so it stays small.
type flood struct {
	mu    sync.Mutex
	start time.Time
	seen  map[[2]int64]int
}

// admit reports whether to handle the update. first is true only for the first
// refused one, so the sender learns about the limit once.
func (f *flood) admit(bot, sender int64, now time.Time) (ok, first bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.seen == nil || now.Sub(f.start) >= time.Minute {
		f.start, f.seen = now, map[[2]int64]int{}
	}
	f.seen[[2]int64{bot, sender}]++
	n := f.seen[[2]int64{bot, sender}]
	return n <= maxUpdates, n == maxUpdates+1
}

// menu is the command that shows the destinations again.
var menu = regexp.MustCompile(`^/menu(?:@\w+)?\s*$`)

var payload = regexp.MustCompile(`^/start(?:@\w+)? +(\S+)\s*$`)

// admission checks the bot inside the transaction and sets app.telegram_bot.
// It fills in the store of a store bot.
type admission func(ctx context.Context, tx pgx.Tx, c *chat.Sender) error

type conversation struct {
	pool   *pgxpool.Pool
	bots   *bot.Service
	chats  *chat.Service
	flood  *flood
	admit  admission
	number int64
	// greet answers a plain /start in a store bot. Nil for the shared bot.
	greet func(language string) map[string]any
}

// sender returns the account of an update in a private chat, or zero.
func (u update) sender() (id int64, language string) {
	switch {
	case u.Member != nil:
		if u.Member.Chat.Type == "private" && u.Member.Chat.ID == u.Member.From.ID {
			return u.Member.From.ID, ""
		}
	case u.Callback != nil:
		return u.Callback.From.ID, u.Callback.From.Language
	case u.Message != nil:
		// The ID of a private chat is the ID of its user.
		if m := u.Message; m.Chat.Type == "private" && m.Chat.ID == m.From.ID {
			return m.From.ID, m.From.Language
		}
	}
	return 0, ""
}

// serve handles one update of a buyer. The caller verified the secret.
func (v conversation) serve(w http.ResponseWriter, r *http.Request, u update) error {
	id, language := u.sender()
	if id <= 0 || u.Callback != nil && (u.Callback.ID == "" || !chat.IsButton(u.Callback.Data)) {
		return nil
	}
	ru := strings.HasPrefix(language, "ru")
	// A block must reach the database even during a flood.
	if u.Member == nil {
		if ok, first := v.flood.admit(v.number, id, time.Now()); !ok {
			if first && u.Message != nil {
				respond(w, id, map[string]any{"text": say(ru, "Xabarlar juda ko‘p. Bir daqiqa kuting: undan oldingi xabarlar do‘konga yuborilmaydi.",
					"Слишком много сообщений. Подождите минуту: до этого сообщения не отправляются магазину.")})
			}
			return nil
		}
	}
	var out map[string]any
	err := transaction.WithinRetryableTx(r.Context(), v.pool, func(tx pgx.Tx) error {
		ctx := r.Context()
		out = nil
		c := chat.Sender{Bot: v.number, ID: id}
		if err := v.admit(ctx, tx, &c); err != nil {
			return err
		}
		first, err := record(ctx, tx, v.number, *u.ID)
		if err != nil || !first {
			return err
		}
		if u.Member != nil {
			switch u.Member.Now.Status {
			case "kicked":
				return chat.Seen(ctx, tx, c, true)
			case "member":
				return chat.Seen(ctx, tx, c, false)
			}
			return nil
		}
		if u.Callback != nil {
			p, err := chat.Press(ctx, tx, c, u.Callback.Data)
			if err != nil {
				return err
			}
			text := say(ru, "Bu tugma endi ishlamaydi. Qayta tanlash uchun: /menu", "Эта кнопка больше не работает. Выбрать снова: /menu")
			if p != nil {
				text = say(ru, "Tanlandi: ", "Выбрано: ") + label(*p, ru)
			}
			out = map[string]any{"method": "answerCallbackQuery", "callback_query_id": u.Callback.ID, "text": clip(text, 200), "show_alert": true}
			return nil
		}
		out, err = v.message(ctx, tx, c, u, ru, language)
		return err
	})
	if err != nil || out == nil {
		return err
	}
	if u.Message != nil {
		respond(w, id, out)
		return nil
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out)
	return nil
}

// respond answers the webhook with a message to the chat.
func respond(w http.ResponseWriter, id int64, out map[string]any) {
	out["method"], out["chat_id"] = "sendMessage", id
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out)
}

// incoming reads the parts that the seller gets. The largest size below the
// download limit wins.
func (u update) incoming() chat.Incoming {
	m := u.Message
	in := chat.Incoming{Update: *u.ID, ID: m.ID, Text: m.Text + m.Caption, Name: m.From.First + " " + m.From.Last}
	if m.Reply != nil {
		in.Reply = m.Reply.ID
	}
	area := 0
	for _, p := range m.Photo {
		if p.Size <= integrations.MaxFile && p.Width*p.Height >= area && p.File != "" && len(p.File) <= 512 {
			area, in.File = p.Width*p.Height, p.File
		}
	}
	return in
}

func (v conversation) message(ctx context.Context, tx pgx.Tx, c chat.Sender, u update, ru bool, language string) (map[string]any, error) {
	text, in := u.Message.Text, u.incoming()
	starts := start.MatchString(text)
	if m := payload.FindStringSubmatch(text); m != nil && chat.IsLink(m[1]) {
		p, err := chat.Link(ctx, tx, c, m[1])
		if err != nil {
			return nil, err
		}
		if p != nil {
			return v.reply(c, say(ru, "Bot ulandi: ", "Бот подключён: ")+label(*p, ru)+hint(ru), ru), nil
		}
		if v.greet == nil {
			return v.reply(c, say(ru, "Havola eskirgan yoki sizga tegishli emas. Do‘konni oching va tugmani qayta bosing.",
				"Ссылка устарела или создана не для вас. Откройте магазин и нажмите кнопку ещё раз."), ru), nil
		}
	}
	if starts && v.greet != nil {
		// The bot belongs to one store, so /start needs no link.
		if err := chat.Open(ctx, tx, c); err != nil {
			return nil, err
		}
		return v.greet(language), nil
	}
	if menu.MatchString(text) {
		if c.Shop != "" {
			if err := chat.Open(ctx, tx, c); err != nil {
				return nil, err
			}
		}
		places, err := chat.Choices(ctx, tx, c)
		if err != nil || len(places) > 0 {
			return v.choose(c, say(ru, "Nima haqida yozmoqchisiz? Tanlang, keyingi xabarlaringiz shu bo‘yicha yuboriladi.",
				"О чём хотите написать? Выберите, и следующие сообщения уйдут по этой теме."), places, ru), err
		}
	}
	route, err := chat.Find(ctx, tx, c)
	if err != nil {
		return nil, err
	}
	if route.Place != nil && menu.MatchString(text) {
		// The menu is empty, so no store of the sender takes a message now.
		return v.reply(c, say(ru, "Do‘kon hozir yangi savol qabul qilmayapti. Keyinroq yozib ko‘ring.",
			"Магазин сейчас не принимает новые вопросы. Напишите позже."), ru), nil
	}
	if !starts {
		// An answer to a message of a seller goes to that seller.
		p, err := chat.Answered(ctx, tx, c, in.Reply)
		if err != nil {
			return nil, err
		}
		if p != nil {
			route = chat.Route{Place: p}
		}
	}
	known := route.Place != nil || len(route.Choices) > 0
	switch {
	case known && !starts && len(u.Message.Photo) > 0 && (in.File == "" || !v.chats.Photos()):
		return v.reply(c, say(ru, "Rasm do‘konga yuborilmadi. Hozir faqat matn yozing.", "Фото не отправлено магазину. Пока можно писать только текст."), ru), nil
	case known && !starts && in.File == "" && strings.TrimSpace(in.Text) == "":
		return v.reply(c, say(ru, "Bu xabar do‘konga yuborilmadi. Faqat matn va rasm yuborish mumkin.", "Это сообщение не отправлено магазину. Можно отправлять только текст и фото."), ru), nil
	case len(route.Choices) > 0:
		return v.choose(c, say(ru, "Savolingiz qaysi do‘kon yoki buyurtma haqida? Tanlang va xabarni qayta yuboring.",
			"О каком магазине или заказе ваш вопрос? Выберите и отправьте сообщение ещё раз."), route.Choices, ru), nil
	case route.Place == nil:
		return v.reply(c, say(ru, "Avval do‘konni oching va buyurtma sahifasidagi tugma orqali botga kiring.",
			"Сначала откройте магазин и перейдите в бот по кнопке на странице заказа."), ru), nil
	case starts:
		return v.reply(c, say(ru, "Tanlangan: ", "Выбрано: ")+label(*route.Place, ru), ru), nil
	}
	announce, err := chat.Receive(ctx, tx, c, *route.Place, in)
	if errors.Is(err, store.ErrClosed) {
		// The update is recorded, so Telegram does not repeat it.
		return v.reply(c, say(ru, "Xabar yuborilmadi: do‘kon hozir yangi savol qabul qilmayapti. Buyurtmangiz haqida yozish uchun: /menu",
			"Сообщение не отправлено: магазин сейчас не принимает новые вопросы. Написать о своём заказе: /menu"), ru), nil
	}
	if err != nil || !announce {
		return nil, err
	}
	// The message is in the inbox of the store. That does not mean that a person read it.
	return v.reply(c, say(ru, "Xabar do‘konga yuborildi: ", "Сообщение отправлено магазину: ")+label(*route.Place, ru)+hint(ru), ru), nil
}

// hint tells how to write about something else.
func hint(ru bool) string {
	return say(ru, "\nBoshqa buyurtma yoki savol uchun: /menu", "\nДругой заказ или вопрос: /menu")
}

// choose offers one button for each place.
func (v conversation) choose(c chat.Sender, text string, places []chat.Place, ru bool) map[string]any {
	rows := [][]any{}
	for _, p := range places {
		rows = append(rows, []any{map[string]string{"text": label(p, ru), "callback_data": p.Button()}})
	}
	return map[string]any{"text": text, "reply_markup": map[string]any{"inline_keyboard": rows}}
}

// reply adds the button of the Mini App in a store bot.
func (v conversation) reply(c chat.Sender, text string, ru bool) map[string]any {
	out := map[string]any{"text": text}
	if c.Shop != "" {
		out["reply_markup"] = appButton(v.bots, v.number, say(ru, "Do‘konni ochish", "Открыть магазин"))
	}
	return out
}

func appButton(bots *bot.Service, id int64, text string) map[string]any {
	return map[string]any{"inline_keyboard": [][]any{{map[string]any{"text": text, "web_app": map[string]string{"url": bots.AppURL(id)}}}}}
}

func say(ru bool, uzbek, russian string) string {
	if ru {
		return russian
	}
	return uzbek
}

func label(p chat.Place, ru bool) string {
	if p.Order == "" {
		return p.Name + say(ru, " · umumiy savol", " · общий вопрос")
	}
	return p.Name + say(ru, " · buyurtma ", " · заказ ") + orders.Label(p.Number)
}

// clip shortens text to the limit of Telegram.
func clip(text string, limit int) string {
	if r := []rune(text); len(r) > limit {
		return string(r[:limit-1]) + "…"
	}
	return text
}

// record returns false for a repeated update.
func record(ctx context.Context, tx pgx.Tx, id, update int64) (bool, error) {
	tag, err := tx.Exec(ctx, `INSERT INTO tezroq.telegram_updates(bot_id,update_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, id, update)
	return tag.RowsAffected() == 1, err
}
