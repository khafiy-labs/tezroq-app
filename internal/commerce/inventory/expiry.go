package inventory

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Sweep retries overdue batches independently, including those missed during downtime.
func Sweep(ctx context.Context, p *pgxpool.Pool) error {
	var first error
	var after time.Time
	last := "00000000-0000-0000-0000-000000000000"
	cutoff := time.Now()
	for {
		rows, err := p.Query(ctx, `SELECT organization_id,store_id,id,expires_at FROM tezroq.reservations
 WHERE status='active' AND expires_at<=$1 AND (expires_at,id)>($2,$3::uuid) ORDER BY expires_at,id LIMIT 100`, cutoff, after, last)
		if err != nil {
			return err
		}
		type batch struct {
			org, shop, id string
			deadline      time.Time
		}
		batches, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (batch, error) {
			var b batch
			err := row.Scan(&b.org, &b.shop, &b.id, &b.deadline)
			return b, err
		})
		if err != nil {
			return err
		}
		for _, b := range batches {
			err = transaction.WithinRetryableTx(ctx, p, func(tx pgx.Tx) error {
				return expire(ctx, tx, b.org, b.shop, b.id)
			})
			if err != nil && first == nil {
				first = err
			}
		}
		if len(batches) < 100 {
			return first
		}
		tail := batches[len(batches)-1]
		after, last = tail.deadline, tail.id
	}
}

func expire(ctx context.Context, tx pgx.Tx, org, shop, id string) error {
	if err := tenant.Scope(ctx, tx, org, shop); err != nil {
		return err
	}
	allowed, err := dbsql.New(tx).ExpireOrderHold(ctx, dbsql.ExpireOrderHoldParams{OrganizationID: org, StoreID: shop, Hold: id})
	if err != nil || !allowed {
		return err
	}
	// The conditional transition serializes competing workers and rolls back with the ledger.
	tag, err := tx.Exec(ctx, `UPDATE tezroq.reservations SET status='released'
 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND status='active' AND expires_at<=clock_timestamp()`, org, shop, id)
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	return settle(ctx, tx, org, shop, id, "", "release", "expiry/")
}

// TransitionOrder runs under the order lock. Roll back the transaction on error.
func TransitionOrder(ctx context.Context, tx pgx.Tx, org, shop, id, actor, status string) error {
	next, kind := "released", "release"
	switch status {
	case "confirmed":
		next = "confirmed"
	case "completed":
		next, kind = "consumed", "handover"
	case "cancelled":
	default:
		return ErrInvalid
	}
	tag, err := tx.Exec(ctx, `UPDATE tezroq.reservations SET status=$4
 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND (
 ($4='confirmed' AND status='active' AND expires_at>clock_timestamp()) OR
 ($4='consumed' AND status='confirmed') OR
 ($4='released' AND status IN ('active','confirmed')))`, org, shop, id, next)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		// An unpaid order whose hold already expired has no stock left to
		// release, so it can still be cancelled.
		var released bool
		if next == "released" {
			if err := tx.QueryRow(ctx, `SELECT status='released' FROM tezroq.reservations WHERE organization_id=$1 AND store_id=$2 AND id=$3`, org, shop, id).Scan(&released); err != nil {
				return err
			}
		}
		if released {
			return nil
		}
		return ErrStock
	}
	if next == "confirmed" {
		return nil
	}
	return settle(ctx, tx, org, shop, id, actor, kind, "order/")
}

func settle(ctx context.Context, tx pgx.Tx, org, shop, id, actor, kind, prefix string) error {
	rows, err := tx.Query(ctx, `SELECT m.id FROM tezroq.reservation_items i JOIN tezroq.stock_movements m
 ON (m.organization_id,m.store_id,m.id)=(i.organization_id,i.store_id,i.movement_id)
 WHERE i.organization_id=$1 AND i.store_id=$2 AND i.reservation_id=$3 ORDER BY m.warehouse_id,m.variant_id`, org, shop, id)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	if len(ids) == 0 {
		// A made-to-order hold (an accepted quote) has no stock lines at all.
		// Lines without movements still mean corrupt data.
		var lines bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.reservation_items WHERE organization_id=$1 AND store_id=$2 AND reservation_id=$3)`, org, shop, id).Scan(&lines); err != nil {
			return err
		}
		if lines {
			return ErrInvalid
		}
		return nil
	}
	query := `WITH released AS (
 UPDATE tezroq.stock_balances b SET reserved=b.reserved-m.reserved_delta%s FROM tezroq.stock_movements m
 WHERE m.organization_id=$1 AND m.store_id=$2 AND m.id=$3 AND m.kind='reserve'
 AND (b.organization_id,b.store_id,b.warehouse_id,b.variant_id)=(m.organization_id,m.store_id,m.warehouse_id,m.variant_id)
 AND b.reserved>=m.reserved_delta RETURNING m.*)
 INSERT INTO tezroq.stock_movements(organization_id,store_id,warehouse_id,variant_id,actor_id,kind,request_key,request_hash,hand_delta,reserved_delta)
 SELECT organization_id,store_id,warehouse_id,variant_id,coalesce(nullif($5,'')::uuid,actor_id),$4,$6::text||id,request_hash,
 CASE WHEN $4='handover' THEN -reserved_delta ELSE 0 END,-reserved_delta FROM released`
	change := ""
	if kind == "handover" {
		change = ", on_hand=b.on_hand-m.reserved_delta"
	}
	query = fmt.Sprintf(query, change)
	for _, mid := range ids {
		tag, err := tx.Exec(ctx, query, org, shop, mid, kind, actor, prefix)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return ErrStock
		}
	}
	return nil
}

// RefreshOrder rechecks stock and slot capacity on a paid order under its order lock.
// The caller rolls back both the release and the new hold on any failure.
func RefreshOrder(ctx context.Context, tx pgx.Tx, org, shop, id, actor string) (string, error) {
	var live bool
	var status string
	var slot SlotRequest
	err := tx.QueryRow(ctx, `SELECT status='active' AND expires_at>clock_timestamp(),status,coalesce(slot_id::text,''),coalesce(slot_units,0)
 FROM tezroq.reservations WHERE organization_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE`, org, shop, id).Scan(&live, &status, &slot.ID, &slot.Units)
	if err != nil || live {
		return id, err
	}
	rows, err := tx.Query(ctx, `SELECT 'refresh/'||m.id,m.warehouse_id::text,m.variant_id::text,m.reserved_delta::text
 FROM tezroq.reservation_items i JOIN tezroq.stock_movements m
 ON (m.organization_id,m.store_id,m.id)=(i.organization_id,i.store_id,i.movement_id)
 WHERE i.organization_id=$1 AND i.store_id=$2 AND i.reservation_id=$3`, org, shop, id)
	if err != nil {
		return "", err
	}
	lines, err := pgx.CollectRows(rows, pgx.RowToStructByPos[ReservationLine])
	if err != nil {
		return "", err
	}
	if len(lines) == 0 {
		// A protected individual-work hold may have no stock rows. Preserve it,
		// rechecking its actual slot, rather than failing after the advance arrives.
		if status == "released" {
			// A legacy/late payment can arrive after a capacity-only hold was
			// released. Rebook exactly the original future slot, never another one.
			hash := sha256.Sum256([]byte("refresh/empty/" + id))
			if slot.ID != "" {
				return HoldScheduledQuote(ctx, tx, actor, org, shop, hash[:], time.Minute, slot)
			}
			return HoldOrder(ctx, tx, actor, org, shop, hash[:], time.Minute)
		}
		if status != "active" {
			return "", ErrStock
		}
		if e := checkHeldSlot(ctx, tx, org, shop, slot.ID); e != nil {
			return "", e
		}
		n, e := ExtendHold(ctx, tx, org, shop, id, time.Now().Add(time.Minute))
		if e != nil {
			return "", e
		}
		if n != 1 {
			return "", ErrStock
		}
		return id, nil
	}
	if err = TransitionOrder(ctx, tx, org, shop, id, actor, "cancelled"); err != nil {
		return "", err
	}
	if slot.ID != "" {
		return ReserveScheduledOrder(ctx, tx, actor, org, shop, lines, slot)
	}
	return ReserveOrder(ctx, tx, actor, org, shop, lines)
}

// CurrentHoldForUpdate reads the active hold under the order lock already held by
// the caller. It is the inventory boundary for audited seller extensions.
func CurrentHoldForUpdate(ctx context.Context, tx pgx.Tx, org, shop, id string) (time.Time, error) {
	return dbsql.New(tx).LockCurrentHold(ctx, dbsql.LockCurrentHoldParams{OrganizationID: org, StoreID: shop, ID: id})
}

// ExtendHold changes only an active hold, without changing stock units.
func ExtendHold(ctx context.Context, tx pgx.Tx, org, shop, id string, deadline time.Time) (int64, error) {
	return dbsql.New(tx).ExtendCurrentHold(ctx, dbsql.ExtendCurrentHoldParams{OrganizationID: org, StoreID: shop, ID: id, Deadline: deadline})
}

// CheckOrderCapacity rechecks the actual held slot on every confirmation,
// even while the nominal hold is still active. The order lock is held by
// callers. The calendar revision write serializes competing confirmations.
func CheckOrderCapacity(ctx context.Context, tx pgx.Tx, org, shop, id string) error {
	var slot string
	e := tx.QueryRow(ctx, `SELECT coalesce(slot_id::text,'') FROM tezroq.reservations WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND status='active' FOR UPDATE`, org, shop, id).Scan(&slot)
	if errors.Is(e, pgx.ErrNoRows) {
		return ErrStock
	}
	if e != nil {
		return e
	}
	return checkHeldSlot(ctx, tx, org, shop, slot)
}
func checkHeldSlot(ctx context.Context, tx pgx.Tx, org, shop, slot string) error {
	if slot == "" {
		return nil
	}
	tag, e := tx.Exec(ctx, `UPDATE tezroq.calendar_slots SET revision=revision+1 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND starts_at>clock_timestamp()`, org, shop, slot)
	if e != nil {
		return e
	}
	if tag.RowsAffected() != 1 {
		return ErrCapacity
	}
	var fits bool
	e = tx.QueryRow(ctx, `SELECT coalesce((SELECT sum(r.slot_units) FROM tezroq.reservations r WHERE r.organization_id=$1 AND r.store_id=$2 AND r.slot_id=$3 AND `+slotOccupies+`),0)<=capacity FROM tezroq.calendar_slots WHERE organization_id=$1 AND store_id=$2 AND id=$3`, org, shop, slot).Scan(&fits)
	if e != nil {
		return e
	}
	if !fits {
		return ErrCapacity
	}
	return nil
}
