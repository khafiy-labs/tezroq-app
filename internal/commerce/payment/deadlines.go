package payment

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// SweepReceiptReviews marks overdue proof reviews in the operator queue. It
// never accepts/rejects a proof, moves money, cancels orders or releases stock.
// The worker only sees due metadata across tenants, not amounts or proofs.
func SweepReceiptReviews(ctx context.Context, p *pgxpool.Pool) error {
	for range 10 {
		rows, err := p.Query(ctx, `SELECT organization_id::text,store_id::text,id::text FROM tezroq.payment_attempts
 WHERE status='pending_review' AND method='transfer' AND review_due_at<=clock_timestamp() AND review_overdue_at IS NULL ORDER BY review_due_at,id LIMIT 100`)
		if err != nil {
			return err
		}
		type due struct{ org, shop, id string }
		list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (due, error) {
			var d due
			err := row.Scan(&d.org, &d.shop, &d.id)
			return d, err
		})
		if err != nil {
			return err
		}
		for _, d := range list {
			if err = transaction.WithinRetryableTx(ctx, p, func(t pgx.Tx) error {
				if err := tenant.Scope(ctx, t, d.org, d.shop); err != nil {
					return err
				}
				_, err := t.Exec(ctx, `UPDATE tezroq.payment_attempts SET review_overdue_at=clock_timestamp()
 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND status='pending_review' AND method='transfer' AND review_due_at<=clock_timestamp() AND review_overdue_at IS NULL`, d.org, d.shop, d.id)
				return err
			}); err != nil {
				return err
			}
		}
		if len(list) < 100 {
			return nil
		}
	}
	return nil
}
