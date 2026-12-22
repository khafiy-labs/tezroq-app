package login

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// ActiveBuyer returns the Telegram ID of an active Mini App session and locks
// the session until the operation completes. It returns pgx.ErrNoRows for any
// other cookie, including a seller session.
func ActiveBuyer(ctx context.Context, tx pgx.Tx, cookie string) (string, error) {
	var id string
	err := tx.QueryRow(ctx, `SELECT external_id FROM tezroq.sessions
 WHERE digest=$1 AND provider='telegram' AND expires_at>now() FOR SHARE`, digest(cookie)).Scan(&id)
	return id, err
}

// CreateBuyer adds the user that acts for one buyer in one organization. It has
// no email, identity or membership, so no login can open it.
func CreateBuyer(ctx context.Context, tx pgx.Tx) (string, error) {
	var id string
	err := tx.QueryRow(ctx, "INSERT INTO tezroq.users(email) VALUES (NULL) RETURNING id::text").Scan(&id)
	return id, err
}
