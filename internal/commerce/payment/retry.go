package payment

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
)

// grantRetry records a seller decision. The unique auto_slot can only be
// non-null once per order. Manual grants remain a separate immutable history.
func grantRetry(ctx context.Context, t pgx.Tx, org, shop, order, attempt, actor, reason string, automatic bool, previous, deadline time.Time) (bool, error) {
	var id string
	err := t.QueryRow(ctx, `INSERT INTO tezroq.transfer_retry_grants(organization_id,store_id,order_id,attempt_id,actor_id,reason,automatic,previous_deadline,deadline)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id::text`, org, shop, order, attempt, actor, reason, automatic, previous, deadline).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

// automaticRetry is called once, after an immutable "no money confirmed"
// review has been recorded, while the same order is locked.
func (r Recorder) automaticRetry(ctx context.Context, t pgx.Tx, order, attempt string) error {
	var prior bool
	if err := t.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.transfer_retry_grants WHERE organization_id=$1 AND store_id=$2 AND order_id=$3)`, r.Organization, r.Store, order).Scan(&prior); err != nil {
		return err
	}
	if prior {
		return nil
	}
	var hold, status string
	var reviewed time.Time
	err := t.QueryRow(ctx, `SELECT coalesce(o.reservation_id::text,''),o.status,rv.reviewed_at FROM tezroq.orders o JOIN tezroq.receipt_reviews rv ON (rv.organization_id,rv.store_id)=(o.organization_id,o.store_id)
 WHERE o.organization_id=$1 AND o.store_id=$2 AND o.id=$3 AND o.status IN ('pending','confirmed','processing','ready') AND o.payment_method='transfer'
 AND o.payment_snapshot ? 'deadlines' AND rv.attempt_id=$4 AND rv.no_money_confirmed AND rv.decision='rejected'`, r.Organization, r.Store, order, attempt).Scan(&hold, &status, &reviewed)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	old := reviewed
	if status == "pending" {
		old, err = inventory.CurrentHoldForUpdate(ctx, t, r.Organization, r.Store, hold)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
	}
	deadline := reviewed.Add(time.Hour)
	if old.After(deadline) {
		deadline = old
	}
	added, err := grantRetry(ctx, t, r.Organization, r.Store, order, attempt, r.Actor, "First verified no-money rejection", true, old, deadline)
	if err != nil || !added {
		return err
	}
	if deadline.Equal(old) || status != "pending" {
		return nil
	}
	n, err := inventory.ExtendHold(ctx, t, r.Organization, r.Store, hold, deadline)
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrConflict
	}
	return nil
}

// AllowManualRetry records an explicit seller decision under the order lock.
// The caller enforces order.update and finance.record when no money has not
// yet been verified, and extends the active hold in the same transaction.
func AllowManualRetry(ctx context.Context, t pgx.Tx, org, shop, order, actor, reason string, previous, deadline time.Time, verified bool) error {
	f, err := load(ctx, t, org, shop, order)
	if err != nil {
		return err
	}
	if f.Method != Transfer || f.closed() || f.AttemptStatus != Rejected || !f.SnapshotDeadlines {
		return ErrConflict
	}
	var noMoney bool
	if err = t.QueryRow(ctx, `SELECT no_money_confirmed OR EXISTS(SELECT FROM tezroq.transfer_retry_grants g WHERE (g.organization_id,g.store_id,g.attempt_id)=(rv.organization_id,rv.store_id,rv.attempt_id)) FROM tezroq.receipt_reviews rv WHERE organization_id=$1 AND store_id=$2 AND attempt_id=$3 AND decision='rejected'`, org, shop, f.AttemptID).Scan(&noMoney); err != nil {
		return err
	}
	if !noMoney && !verified {
		return ErrDenied
	}
	added, err := grantRetry(ctx, t, org, shop, order, f.AttemptID, actor, reason, false, previous, deadline)
	if err != nil {
		return err
	}
	if !added {
		return ErrConflict
	}
	return nil
}

func (r Recorder) retryResult(ctx context.Context, t pgx.Tx, order string, result *reviewResult) error {
	if result.Status != Rejected {
		return nil
	}
	err := t.QueryRow(ctx, `SELECT deadline FROM tezroq.transfer_retry_grants WHERE organization_id=$1 AND store_id=$2 AND order_id=$3 AND attempt_id=$4 ORDER BY granted_at DESC,id DESC LIMIT 1`, r.Organization, r.Store, order, result.Attempt).Scan(&result.RetryUntil)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	return err
}
