package bot

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
)

// Buyer checks Mini App data against the token of one connected bot. It
// returns an empty ID for an unknown bot or a wrong signature.
func (s *Service) Buyer(ctx context.Context, id int64, raw string, now time.Time) (string, []byte, error) {
	if !s.Enabled() {
		return "", nil, nil
	}
	var b *Bot
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) (err error) {
		b, err = Find(ctx, tx, id)
		return err
	})
	if b == nil || err != nil {
		return "", nil, err
	}
	token, err := s.Token(b)
	if err != nil {
		return "", nil, err
	}
	user, proof := integrations.Telegram(token, raw, now)
	return user, proof, nil
}

// Admits reports whether a session of this bot is valid in the store. Only the
// connected bot and sessions from after the last token change count, because
// anyone with the old token could sign data for any Telegram user.
func Admits(ctx context.Context, tx pgx.Tx, org, shop string, id int64, opened time.Time) (bool, error) {
	var ok bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM tezroq.store_bots
 WHERE organization_id=$1 AND store_id=$2 AND bot_id=$3 AND token_changed_at<=$4)`, org, shop, id, opened).Scan(&ok)
	return ok, err
}
