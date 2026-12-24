package bot

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// CheckDraft decides who reads a public store. Everybody reads a store that was
// opened once. Only a tester of its bot and its owner read a draft. Another
// person gets pgx.ErrNoRows, the same as for an unknown slug, so the answer
// does not tell that the store exists. The tenant context of tx must be the
// store, and it stays so.
func CheckDraft(r *http.Request, tx pgx.Tx, org, shop, state string) error {
	if state != store.Draft {
		return nil
	}
	cookie, err := r.Cookie("__Host-session")
	if err != nil || cookie.Value == "" {
		return pgx.ErrNoRows
	}
	session, err := buyer(r, tx, cookie.Value)
	if err == nil {
		return admitTester(r.Context(), tx, org, shop, session)
	}
	if !errors.Is(err, ErrBuyer) {
		return err
	}
	return admitOwner(r.Context(), tx, org, shop, cookie.Value)
}

// admitTester accepts a session that the store accepts, of a current tester.
func admitTester(ctx context.Context, tx pgx.Tx, org, shop string, session login.Buyer) error {
	if session.Bot != 0 {
		ok, err := Admits(ctx, tx, org, shop, session.Bot, session.Opened)
		if err != nil {
			return err
		}
		if !ok {
			return pgx.ErrNoRows
		}
	}
	ok, err := IsTester(ctx, tx, org, shop, session.Telegram)
	if err == nil && !ok {
		err = pgx.ErrNoRows
	}
	return err
}

// admitOwner accepts the seller session of a person who can open the store.
func admitOwner(ctx context.Context, tx pgx.Tx, org, shop, cookie string) error {
	seller, err := login.ActiveSeller(ctx, tx, cookie)
	if err != nil {
		return err
	}
	user, err := login.FindUser(ctx, tx, seller)
	if err != nil {
		return err
	}
	if user == "" {
		return pgx.ErrNoRows
	}
	err = store.Scope(ctx, tx, user, org, shop)
	if errors.Is(err, store.ErrNotMember) {
		return pgx.ErrNoRows
	}
	if err != nil {
		return err
	}
	member, err := access.Load(ctx, tx, org, shop, user)
	if errors.Is(err, access.ErrNotMember) || err == nil && !member.Allows(access.StoreSalesManage) {
		return pgx.ErrNoRows
	}
	if err != nil {
		return err
	}
	return tenant.Scope(ctx, tx, org, shop)
}
