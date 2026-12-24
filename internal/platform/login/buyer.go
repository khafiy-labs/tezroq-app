package login

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// Buyer is an active Mini App session.
type Buyer struct {
	Telegram string
	// Bot is the store bot that signed the data. Zero means the shared bot.
	Bot    int64
	Opened time.Time
	// Name and Username come from the signed data. They can be empty.
	Name, Username string
}

// Account is a Telegram user from signed Mini App data.
type Account struct{ ID, Name, Username string }

// ActiveBuyer returns the active Mini App session of the cookie and locks it
// until the operation completes. It returns pgx.ErrNoRows for any other cookie,
// including a seller session.
func ActiveBuyer(ctx context.Context, tx pgx.Tx, cookie string) (Buyer, error) {
	var b Buyer
	err := tx.QueryRow(ctx, `SELECT external_id,coalesce(bot_id,0),created_at,telegram_name,telegram_username FROM tezroq.sessions
 WHERE digest=$1 AND provider='telegram' AND expires_at>now() FOR SHARE`, digest(cookie)).Scan(&b.Telegram, &b.Bot, &b.Opened, &b.Name, &b.Username)
	return b, err
}

// CreateBuyer adds the user that acts for one buyer in one organization. It has
// no email, identity or membership, so no login can open it.
func CreateBuyer(ctx context.Context, tx pgx.Tx) (string, error) {
	var id string
	err := tx.QueryRow(ctx, "INSERT INTO tezroq.users(email) VALUES (NULL) RETURNING id::text").Scan(&id)
	return id, err
}
