// Package tenant sets the transaction-local settings that row level security
// and the audit triggers read. set_config(..., true) behaves like SET LOCAL:
// the context ends with the transaction and never leaks to the next user of
// the pooled connection.
package tenant

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// Scope limits the rest of tx to one store and clears app.user_id, so tenant
// queries see only that store. The caller must have authorized the store.
func Scope(ctx context.Context, tx pgx.Tx, organization, store string) error {
	_, err := tx.Exec(ctx, `SELECT set_config('app.user_id','',true),
 set_config('app.organization_id',$1,true),set_config('app.store_id',$2,true)`, organization, store)
	return err
}

// User exposes the memberships of one user before a store is selected.
func User(ctx context.Context, tx pgx.Tx, user string) error {
	_, err := tx.Exec(ctx, "SELECT set_config('app.user_id',$1,true)", user)
	return err
}

// Actor names the user behind the following writes.
func Actor(ctx context.Context, tx pgx.Tx, actor string) error {
	_, err := tx.Exec(ctx, "SELECT set_config('app.actor_id',$1,true)", actor)
	return err
}

// Audit names the user and the request behind the following writes.
func Audit(ctx context.Context, tx pgx.Tx, actor, request string) error {
	_, err := tx.Exec(ctx, "SELECT set_config('app.actor_id',$1,true),set_config('app.request_id',$2,true)", actor, request)
	return err
}
