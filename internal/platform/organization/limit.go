package organization

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// ErrLimit means that the account cannot own one more store.
var ErrLimit = &api.Error{Status: 409, Code: "STORE_LIMIT"}

// lockOwner makes parallel ownership changes of one account wait for each other
// and exposes the stores of the account to tx.
func lockOwner(ctx context.Context, tx pgx.Tx, user string) error {
	if err := dbsql.New(tx).LockKey(ctx, "tezroq.ownership:"+user); err != nil {
		return err
	}
	return tenant.User(ctx, tx, user)
}

// CheckLimit returns ErrLimit if user cannot become an owner of store. Every
// path that grants the owner role calls it in the transaction of the grant.
// It keeps the store scope of tx.
func CheckLimit(ctx context.Context, tx pgx.Tx, user, store string) error {
	if err := lockOwner(ctx, tx, user); err != nil {
		return err
	}
	allowed, err := dbsql.New(tx).MayOwnStore(ctx, dbsql.MayOwnStoreParams{UserID: user, StoreID: store})
	if err != nil {
		return err
	}
	if err := tenant.User(ctx, tx, ""); err != nil {
		return err
	}
	if !allowed {
		return ErrLimit
	}
	return nil
}
