package customer

import (
	"context"
	"errors"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
)

// AskContact lets the account share its phone with the bot for one store in
// the next ten minutes. The account must come from an active Mini App session.
func AskContact(ctx context.Context, tx pgx.Tx, org, shop, telegram string, bot int64) error {
	_, err := tx.Exec(ctx, `INSERT INTO tezroq.contact_requests(organization_id,store_id,bot_id,telegram_id,expires_at) VALUES($1,$2,$3,$4,now()+interval '10 minutes')
 ON CONFLICT(bot_id,telegram_id,organization_id,store_id) DO UPDATE SET phone=NULL,expires_at=excluded.expires_at`, org, shop, bot, telegram)
	return err
}

// ReceiveContact keeps a phone for one hour for the store that asked last. The
// caller took the sender from a verified webhook and checked that the contact
// belongs to the sender. Without a request it keeps nothing.
func ReceiveContact(ctx context.Context, tx pgx.Tx, bot, sender int64, raw string) error {
	// Telegram sends an international number, often without the plus sign.
	phone, err := NormalizePhone("+" + strings.TrimLeft(strings.TrimSpace(raw), "+"))
	if err != nil {
		return nil
	}
	id := strconv.FormatInt(sender, 10)
	if _, err = tx.Exec(ctx, "SELECT set_config('app.telegram_bot',$1,true),set_config('app.telegram_sender',$2,true)", strconv.FormatInt(bot, 10), id); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE tezroq.contact_requests SET phone=$3,expires_at=now()+interval '1 hour' WHERE (bot_id,telegram_id,organization_id,store_id) IN
 (SELECT bot_id,telegram_id,organization_id,store_id FROM tezroq.contact_requests
 WHERE bot_id=$1 AND telegram_id=$2 AND phone IS NULL AND expires_at>now() ORDER BY expires_at DESC LIMIT 1)`, bot, id, phone)
	return err
}

// SharedContact returns the phone that Telegram confirmed for this checkout, or
// an empty text.
func SharedContact(ctx context.Context, tx pgx.Tx, org, shop, telegram string) (string, error) {
	var phone string
	err := tx.QueryRow(ctx, `SELECT phone FROM tezroq.contact_requests
 WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3 AND phone IS NOT NULL AND expires_at>now() ORDER BY expires_at DESC LIMIT 1`, org, shop, telegram).Scan(&phone)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return phone, err
}

// DropContact deletes the shared phone after the order or on request.
func DropContact(ctx context.Context, tx pgx.Tx, org, shop, telegram string) error {
	_, err := tx.Exec(ctx, "DELETE FROM tezroq.contact_requests WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3", org, shop, telegram)
	return err
}
