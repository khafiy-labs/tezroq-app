package webhook

import (
	"context"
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
	if sender == 0 || !limit.admit(bot, sender, time.Now()) {
		return nil
	}
	return transaction.WithinRetryableTx(ctx, pool, func(tx pgx.Tx) error {
		if err := admit(tx); err != nil {
			return err
		}
		// A repeated update finds no open request, so it needs no record.
		return customer.ReceiveContact(ctx, tx, bot, sender, phone)
	})
}
