package customer

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Backfill links up to 100 legacy orders per transaction. Repeat until zero.
// The actor must come from the authenticated session.
func Backfill(ctx context.Context, tx pgx.Tx, actor, org, shop string) (int, error) {
	var count int
	err := pgx.BeginFunc(ctx, tx, func(t pgx.Tx) error {
		if err := store.Scope(ctx, t, actor, org, shop); err != nil {
			return err
		}
		var owner bool
		if err := t.QueryRow(ctx, `SELECT role='owner' FROM tezroq.memberships WHERE organization_id=$1 AND store_id=$2 AND user_id=$3 AND blocked_at IS NULL`, org, shop, actor).Scan(&owner); err != nil {
			return err
		}
		if !owner {
			return errors.New("owner required")
		}
		// Serialize batches before reading missing links, including simultaneous retries.
		if _, err := t.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('customer/'||$1::uuid::text,0))`, shop); err != nil {
			return err
		}
		rows, err := t.Query(ctx, `SELECT id::text,coalesce(source,'legacy'),contact FROM tezroq.orders o
 WHERE organization_id=$1 AND store_id=$2 AND NOT EXISTS
 (SELECT FROM tezroq.customer_orders h WHERE (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id))
 ORDER BY id LIMIT 100`, org, shop)
		if err != nil {
			return err
		}
		type order struct{ ID, Source, Contact string }
		batch, err := pgx.CollectRows(rows, pgx.RowToStructByPos[order])
		if err != nil {
			return err
		}
		for _, o := range batch {
			if err := Record(ctx, t, org, shop, o.ID, "", o.Source, o.Contact, "", nil); err != nil {
				return err
			}
		}
		count = len(batch)
		return nil
	})
	if err != nil {
		return 0, err
	}
	return count, nil
}

// MergeHistory moves purchaser history only. Supply the authenticated actor
// and request ID, never a caller-selected identity.
func MergeHistory(ctx context.Context, tx pgx.Tx, actor, org, shop, request, from, to string) (int64, error) {
	if err := store.Scope(ctx, tx, actor, org, shop); err != nil {
		return 0, err
	}
	var n int64
	err := tx.QueryRow(ctx, "SELECT tezroq.merge_customer_history($1,$2,$3,$4)", actor, request, from, to).Scan(&n)
	return n, err
}
