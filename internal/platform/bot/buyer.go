package bot

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// ErrBuyer refuses a request without a Mini App session for the store.
var ErrBuyer = &api.Error{Status: 401, Code: "UNAUTHORIZED"}

// Visit authenticates the buyer and opens the public store. It returns
// pgx.ErrNoRows for an unknown slug, and for a draft store if the buyer is not
// a tester.
func Visit(r *http.Request, tx pgx.Tx, slug string) (store.Shop, login.Buyer, error) {
	ctx := r.Context()
	cookie, err := r.Cookie("__Host-session")
	if err != nil {
		return store.Shop{}, login.Buyer{}, ErrBuyer
	}
	session, err := buyer(r, tx, cookie.Value)
	if err != nil {
		return store.Shop{}, session, err
	}
	shop, err := store.OpenShop(ctx, tx, slug)
	if err != nil {
		return shop, session, err
	}
	if shop.State == store.Draft {
		return shop, session, admitTester(ctx, tx, shop.OrganizationID, shop.StoreID, session)
	}
	if session.Bot == 0 {
		return shop, session, nil
	}
	ok, err := Admits(ctx, tx, shop.OrganizationID, shop.StoreID, session.Bot, session.Opened)
	if err == nil && !ok {
		err = ErrBuyer
	}
	return shop, session, err
}

// buyer returns the Mini App session of the cookie, or ErrBuyer.
func buyer(r *http.Request, tx pgx.Tx, cookie string) (login.Buyer, error) {
	session, err := login.ActiveBuyer(r.Context(), tx, cookie)
	// Telegram accounts on one phone share cookies. The header can only
	// refuse a session of another account. It never identifies the buyer.
	if errors.Is(err, pgx.ErrNoRows) || err == nil && r.Header.Get("X-Telegram-User") != session.Telegram {
		return session, ErrBuyer
	}
	return session, err
}

// Buyer checks Mini App data against the token of one connected bot. It
// returns an empty account for an unknown bot or a wrong signature.
func (s *Service) Buyer(ctx context.Context, id int64, raw string, now time.Time) (login.Account, []byte, error) {
	if !s.Enabled() {
		return login.Account{}, nil, nil
	}
	var b *Bot
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) (err error) {
		b, err = Find(ctx, tx, id)
		return err
	})
	if b == nil || err != nil {
		return login.Account{}, nil, err
	}
	token, err := s.Token(b)
	if err != nil {
		return login.Account{}, nil, err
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
