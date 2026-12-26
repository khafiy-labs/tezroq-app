package webhook

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
)

func (u update) managedMessage() bool {
	if u.Managed != nil {
		return true
	}
	if u.Message == nil {
		return false
	}
	if u.Message.ManagedCreated != nil {
		return true
	}
	text := strings.TrimSpace(u.Message.Text)
	fields := strings.Fields(text)
	return len(fields) > 0 && (strings.Split(fields[0], "@")[0] == "/manage" ||
		len(fields) > 1 && strings.Split(fields[0], "@")[0] == "/start" && strings.HasPrefix(fields[1], bot.ManagedPrefix))
}

// The caller has already verified the configured shared bot webhook secret.
// Generic managed_bot updates can mean a token or owner change; they must
// never claim a candidate, fetch a token or replace a connected bot.
func handleManaged(w http.ResponseWriter, r *http.Request, bots *bot.Service, limit *flood, id int64, u update) error {
	if !bots.ManagedEnabled() || id != bots.Shared {
		return nil
	}
	if u.Managed != nil {
		if !u.Managed.Bot.IsBot {
			return nil
		}
		return transaction.WithinRetryableTx(r.Context(), bots.DB, func(tx pgx.Tx) error {
			return bots.ManagedChanged(r.Context(), tx, u.Managed.Bot.ID, u.Managed.User.ID)
		})
	}
	if u.Message == nil {
		return nil
	}
	m := u.Message
	if m.Chat.Type != "private" || m.Chat.ID != m.From.ID || m.From.ID <= 0 || m.From.IsBot || len(m.Forwarded) > 0 {
		return nil
	}
	if ok, _ := limit.admit(id, m.From.ID, time.Now()); !ok {
		return nil
	}
	ru := strings.HasPrefix(m.From.Language, "ru")
	var out map[string]any
	err := transaction.WithinRetryableTx(r.Context(), bots.DB, func(tx pgx.Tx) error {
		ctx := r.Context()
		out = nil
		if _, err := tx.Exec(ctx, `SELECT set_config('app.telegram_bot',$1,true)`, strconv.FormatInt(id, 10)); err != nil {
			return err
		}
		first, err := record(ctx, tx, id, *u.ID)
		if err != nil || !first {
			return err
		}
		reply := func(uz, rus string) { out = map[string]any{"text": say(ru, uz, rus)} }
		if m.ManagedCreated != nil {
			c := m.ManagedCreated
			if !c.Bot.IsBot {
				return nil
			}
			ok, err := bots.ManagedCandidate(ctx, tx, m.From.ID, c.Bot.ID, c.Bot.Username, m.Date, c.RequestID)
			if err != nil {
				return err
			}
			if ok {
				reply("Bot yaratildi. Panelga qayting, bot do‘koningizga o‘zi ulanadi.", "Бот создан. Вернитесь в панель, бот подключится к магазину сам.")
				out["reply_markup"] = map[string]bool{"remove_keyboard": true}
			} else {
				reply("Bu bot ulanmadi: uning foydalanuvchi nomi paneldagidan boshqa. Panelda qaytadan boshlang.", "Этот бот не подключён: его имя пользователя отличается от указанного в панели. Начните заново в панели.")
			}
			return nil
		}
		// The link of the panel arrives as /start manage_{code}.
		fields := strings.Fields(m.Text)
		var button *bot.ManagedButton
		if len(fields) == 2 {
			if button, err = bots.ManagedProof(ctx, tx, strings.TrimPrefix(fields[1], bot.ManagedPrefix), m.From.ID); err != nil {
				return err
			}
		}
		if button == nil {
			reply("Havola eskirgan yoki boshqa akkauntda ochilgan. Panelga qaytib, «Botni yaratish» tugmasini qayta bosing.", "Ссылка устарела или открыта в другом аккаунте. Вернитесь в панель и снова нажмите «Создать бота».")
			return nil
		}
		reply("@"+button.Username+" botini yaratish uchun pastdagi tugmani bosing va tasdiqlang. Foydalanuvchi nomini o‘zgartirmang.", "Нажмите кнопку ниже и подтвердите создание @"+button.Username+". Не меняйте имя пользователя.")
		out["reply_markup"] = button.Keyboard()
		return nil
	})
	if err == nil && out != nil {
		respond(w, m.From.ID, out)
	}
	return err
}

// Keep webhook code free of external transport calls; Telegram receives a
// valid Bot API reply only after the durable request transaction commits.
