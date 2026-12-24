package webhook

import (
	"context"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
)

// shares reports whether the update carries a contact instead of a text.
func (u update) shares() bool { return u.Message != nil && u.Message.Contact != nil }

// ownPhone returns the phone only when the sender shared the own contact in a
// private chat. Anyone can send the card of another person or forward one.
func (u update) ownPhone() (sender int64, phone string) {
	id, _ := u.sender()
	c := u.Message.Contact
	if id <= 0 || c.User != id || u.Message.Forwarded != nil {
		return 0, ""
	}
	return id, c.Phone
}

// share gives an own phone to the checkout that asked for it. The buyer sees
// the result in the Mini App, so the bot sends no answer. The caller verified
// the secret, and admit checks the bot again inside the transaction.
func share(ctx context.Context, pool *pgxpool.Pool, limit *flood, u update, bot int64, admit func(pgx.Tx) error) error {
	sender, phone := u.ownPhone()
	if u.ID == nil || sender == 0 {
		return nil
	}
	if ok, _ := limit.admit(bot, sender, time.Now()); !ok {
		return nil
	}
	return transaction.WithinRetryableTx(ctx, pool, func(tx pgx.Tx) error {
		if err := admit(tx); err != nil {
			return err
		}
		// Record the update in the same transaction, even when there is no
		// unique request. A replay must not fill a later checkout.
		if _, err := tx.Exec(ctx, "SELECT set_config('app.telegram_bot',$1,true),set_config('app.telegram_sender',$2,true)",
			strconv.FormatInt(bot, 10), strconv.FormatInt(sender, 10)); err != nil {
			return err
		}
		first, err := record(ctx, tx, bot, *u.ID)
		if err != nil || !first {
			return err
		}
		return customer.ReceiveContact(ctx, tx, bot, sender, phone)
	})
}
