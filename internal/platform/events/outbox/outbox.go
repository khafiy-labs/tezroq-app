// Package outbox lets a module publish an event in its own transaction.
package outbox

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// Publish stores the event for the worker. It is delivered only if tx commits.
// order is empty for events that do not concern an order.
func Publish(ctx context.Context, tx pgx.Tx, organization, store, kind, order string) error {
	_, err := tx.Exec(ctx, `INSERT INTO tezroq.outbox(organization_id,store_id,kind,order_id)
 VALUES($1,$2,$3,nullif($4,'')::uuid)`, organization, store, kind, order)
	return err
}
