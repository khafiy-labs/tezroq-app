package webhook

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"io"
	"net/http"
	"regexp"
	"strconv"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

var process = regexp.MustCompile(`^process:([a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}):([1-9][0-9]{0,18})$`)

type update struct {
	ID       *int64 `json:"update_id"`
	Callback *struct {
		ID   string `json:"id"`
		From struct{ ID int64 }
		Data string
	} `json:"callback_query"`
}

// Telegram resends every update that does not get a 2xx answer, so anything
// that a retry cannot fix is acknowledged with 200. The seller learns the
// outcome from the callback answer in the response body. Only a database
// failure returns 500, so Telegram retries it.
var replies = map[int]string{
	200: "Buyurtma jarayonga olindi.",
	403: "Bu amal uchun ruxsatingiz yo‘q.",
	404: "Buyurtma topilmadi.",
	409: "Buyurtma allaqachon o‘zgargan. Ro‘yxatni yangilang.",
	422: "Bu amalni bajarib bo‘lmaydi.",
}

const (
	unlinked    = "Bu Telegram akkaunt do‘koningizga ulanmagan."
	suspended   = "Do‘kon vaqtincha to‘xtatilgan."
	unsupported = "Bu tugma endi ishlamaydi."
)

func answer(w http.ResponseWriter, callback, text string) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]string{"method": "answerCallbackQuery", "callback_query_id": callback, "text": text})
}

func Telegram(pool *pgxpool.Pool, ref, secret string) http.HandlerFunc {
	bot, parseErr := strconv.ParseInt(ref, 10, 64)
	return func(w http.ResponseWriter, r *http.Request) {
		keys := r.Header.Values("X-Telegram-Bot-Api-Secret-Token")
		if parseErr != nil || bot <= 0 || chi.URLParam(r, "bot_ref") != ref || secret == "" || len(keys) != 1 || subtle.ConstantTimeCompare([]byte(keys[0]), []byte(secret)) != 1 {
			w.WriteHeader(401)
			return
		}
		var u update
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
		if err != nil || json.Unmarshal(raw, &u) != nil || u.ID == nil || *u.ID < 0 {
			w.WriteHeader(400)
			return
		}
		c := u.Callback
		if c == nil || c.ID == "" || c.From.ID <= 0 {
			// Messages, /start and other update types are not handled here.
			w.WriteHeader(200)
			return
		}
		match := process.FindStringSubmatch(c.Data)
		if match == nil {
			answer(w, c.ID, unsupported)
			return
		}
		version, err := strconv.ParseInt(match[2], 10, 64)
		if err != nil {
			answer(w, c.ID, unsupported)
			return
		}
		ctx := r.Context()
		status, duplicate := 0, false
		err = transaction.WithinRetryableTx(ctx, pool, func(tx pgx.Tx) error {
			// Row level security exposes only this bot and sender.
			if _, e := tx.Exec(ctx, `SELECT set_config('app.telegram_bot',$1,true),set_config('app.telegram_sender',$2,true)`,
				strconv.FormatInt(bot, 10), strconv.FormatInt(c.From.ID, 10)); e != nil {
				return e
			}
			tag, e := tx.Exec(ctx, `INSERT INTO tezroq.telegram_updates(bot_id,update_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, bot, *u.ID)
			if e != nil {
				return e
			}
			if tag.RowsAffected() == 0 {
				duplicate = true
				return nil
			}
			var s cart.Service
			var actor string
			e = tx.QueryRow(ctx, `SELECT organization_id,store_id,user_id FROM tezroq.telegram_sellers WHERE bot_id=$1 AND sender_id=$2`, bot, c.From.ID).Scan(&s.Scope.OrganizationID, &s.Scope.StoreID, &actor)
			if errors.Is(e, pgx.ErrNoRows) {
				return errUnlinked
			}
			if e != nil {
				return e
			}
			frozen, e := store.Frozen(ctx, tx, s.Scope.OrganizationID, s.Scope.StoreID)
			if e != nil {
				return e
			}
			if frozen {
				return errSuspended
			}
			key := fmt.Sprintf("telegram/%d/%d", bot, *u.ID)
			status, e = s.TransitionOrder(ctx, tx, actor, key, cart.Transition{OrderID: match[1], ExpectedVersion: version, Status: "processing", Reason: "Telegram"}, cart.OrderFacts{})
			if e != nil {
				return e
			}
			if status != 200 {
				return errRejected
			}
			return nil
		})
		switch {
		case duplicate:
			w.WriteHeader(200)
		case errors.Is(err, errUnlinked):
			answer(w, c.ID, unlinked)
		case errors.Is(err, errSuspended):
			answer(w, c.ID, suspended)
		case errors.Is(err, store.ErrNotMember), errors.Is(err, access.ErrNotMember):
			answer(w, c.ID, replies[403])
		case err == nil, errors.Is(err, errRejected):
			text, ok := replies[status]
			if !ok {
				text = replies[422]
			}
			answer(w, c.ID, text)
		default:
			w.WriteHeader(500)
		}
	}
}

var (
	errRejected  = errors.New("telegram action rejected")
	errUnlinked  = errors.New("telegram sender not linked")
	errSuspended = errors.New("store is suspended")
)
