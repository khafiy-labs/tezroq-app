package events

import (
	"context"
	"errors"
	"os"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
)

type target struct {
	user, locale, channel, address string
	chat                           int64
}

func (t target) deliver(ctx context.Context, bot string, email integrations.Send) (*string, error) {
	body := "Mahsulot limitidan bir birlik ishlatildi."
	if t.locale == "ru" {
		body = "Использована одна единица лимита товаров."
	}
	if t.channel == "telegram" {
		if !integrations.TelegramMessage(ctx, bot, t.chat, body) {
			return &body, nil
		}
	} else if !integrations.Address(t.address) || email == nil || email(t.address, body) != nil {
		return nil, errors.New("notification email unavailable")
	}
	return nil, nil
}

func (w *receiver) notify(ctx context.Context, org, store, id string) error {
	scoped := func(run func(pgx.Tx) error) error {
		return pgx.BeginFunc(ctx, w.pool, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `SELECT set_config('app.organization_id',$1,true),set_config('app.store_id',$2,true)`, org, store); err != nil {
				return err
			}
			return run(tx)
		})
	}
	var pending []target
	err := scoped(func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT t.user_id::text,t.locale,c.channel,coalesce(t.address,''),coalesce(t.chat_id,0)
 FROM tezroq.notification_targets t CROSS JOIN (VALUES ('telegram'),('email')) c(channel)
 WHERE ((c.channel='telegram' AND t.telegram) OR (c.channel='email' AND t.address IS NOT NULL))
 AND NOT EXISTS (SELECT FROM tezroq.deliveries_log d WHERE d.event_id=$1 AND d.user_id=t.user_id AND d.channel=c.channel)
 ORDER BY c.channel DESC`, id)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var t target
			if err := rows.Scan(&t.user, &t.locale, &t.channel, &t.address, &t.chat); err != nil {
				return err
			}
			pending = append(pending, t)
		}
		return rows.Err()
	})
	if err != nil {
		return err
	}
	var email integrations.Send
	if os.Getenv("LOGIN_MAIL") == "smtp" {
		email = integrations.SMTP(os.Getenv("SMTP_HOST"), os.Getenv("SMTP_USER"), os.Getenv("SMTP_PASSWORD"), os.Getenv("SMTP_FROM"))
	} else if os.Getenv("LOGIN_MAIL") == "local" && os.Getenv("APP_ENV") == "local" && os.Getenv("LOGIN_DIR") != "" {
		email = integrations.Local(os.Getenv("LOGIN_DIR"))
	}
	var failed error
	for _, t := range pending {
		if err := ctx.Err(); err != nil {
			return err
		}
		panel, err := t.deliver(ctx, os.Getenv("TELEGRAM_BOT_TOKEN"), email)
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
