package webhook

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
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
	Callback struct {
		From struct{ ID int64 }
		Data string
	} `json:"callback_query"`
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
		if err != nil || json.Unmarshal(raw, &u) != nil || u.ID == nil || *u.ID < 0 || u.Callback.From.ID <= 0 {
			w.WriteHeader(400)
			return
		}
		match := process.FindStringSubmatch(u.Callback.Data)
		if match == nil {
			w.WriteHeader(400)
			return
		}
		version, err := strconv.ParseInt(match[2], 10, 64)
		if err != nil {
			w.WriteHeader(400)
			return
		}
		ctx := r.Context()
		status := 200
		err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			tag, e := tx.Exec(ctx, `INSERT INTO tezroq.telegram_updates(bot_id,update_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, bot, *u.ID)
			if e != nil || tag.RowsAffected() == 0 {
				return e
			}
			var s cart.Service
			var actor string
			e = tx.QueryRow(ctx, `SELECT organization_id,store_id,user_id FROM tezroq.telegram_sellers WHERE bot_id=$1 AND sender_id=$2`, bot, u.Callback.From.ID).Scan(&s.Scope.OrganizationID, &s.Scope.StoreID, &actor)
			if errors.Is(e, pgx.ErrNoRows) {
				return access.ErrNotMember
			}
			if e != nil {
				return e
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
		case errors.Is(err, store.ErrNotMember), errors.Is(err, access.ErrNotMember):
			status = 403
		case err != nil && !errors.Is(err, errRejected):
			status = 500
		}
		w.WriteHeader(status)
	}
}

var errRejected = errors.New("telegram action rejected")
