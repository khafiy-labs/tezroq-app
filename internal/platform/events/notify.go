package events

import (
	"context"
	"errors"
	"github.com/khafiy-labs/tezroq-app/database/transaction"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

type target struct {
	user, locale, channel, address string
	chat                           int64
}

func quotaText(locale string) string {
	if locale == "ru" {
		return "Добавлен новый товар. В лимите тарифа стало на одно место меньше."
	}
	return "Yangi mahsulot qo‘shildi. Tarif limitida bitta joy kamaydi."
}

func (t target) deliver(ctx context.Context, bot string, email integrations.Send, body string) (*string, error) {
	if t.channel == "telegram" {
		if !integrations.TelegramMessage(ctx, bot, t.chat, body) {
			return &body, nil
		}
	} else if !integrations.Address(t.address) || email == nil || email(t.address, "Tijoratchi", body) != nil {
		return nil, errors.New("notification email unavailable")
	}
	return nil, nil
}

// recipients gives the text of an event and the people that must still get it.
type recipients func(ctx context.Context, tx pgx.Tx, id string) (func(locale string) string, []target, error)

// notifications has an entry for each kind of event with a message.
var notifications = map[string]recipients{
	"product.quota_consumed.v1": quotaMessage,
	planRequested:               planMessage,
	planNotice:                  planMessage,
}

func quotaMessage(ctx context.Context, tx pgx.Tx, id string) (func(string) string, []target, error) {
	var pending []target
	rows, err := tx.Query(ctx, `SELECT t.user_id::text,t.locale,c.channel,coalesce(t.address,''),coalesce(t.chat_id,0)
 FROM tezroq.notification_targets t CROSS JOIN (VALUES ('telegram'),('email')) c(channel)
 WHERE ((c.channel='telegram' AND t.telegram) OR (c.channel='email' AND t.address IS NOT NULL))
 AND NOT EXISTS (SELECT FROM tezroq.deliveries_log d WHERE d.event_id=$1 AND d.user_id=t.user_id AND d.channel=c.channel)
 ORDER BY c.channel DESC`, id)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var t target
		if err := rows.Scan(&t.user, &t.locale, &t.channel, &t.address, &t.chat); err != nil {
			return nil, nil, err
		}
		pending = append(pending, t)
	}
	return quotaText, pending, rows.Err()
}

func (w *receiver) notify(ctx context.Context, org, store, id string, find recipients) error {
	scoped := func(run func(pgx.Tx) error) error {
		return transaction.WithinRetryableTx(ctx, w.pool, func(tx pgx.Tx) error {
			if err := tenant.Scope(ctx, tx, org, store); err != nil {
				return err
			}
			return run(tx)
		})
	}
	var pending []target
	var text func(string) string
	err := scoped(func(tx pgx.Tx) (err error) {
		text, pending, err = find(ctx, tx, id)
		return err
	})
	if err != nil {
		return err
	}
	var failed error
	for _, t := range pending {
		if err := ctx.Err(); err != nil {
			return err
		}
		panel, err := t.deliver(ctx, w.token, w.send, text(t.locale))
		if err != nil {
			failed = err
			continue
		}
		if err := scoped(func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `INSERT INTO tezroq.deliveries_log(organization_id,store_id,event_id,user_id,channel,panel_message)
 VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, org, store, id, t.user, t.channel, panel)
			return err
		}); err != nil {
			return err
		}
	}
	return failed
}
