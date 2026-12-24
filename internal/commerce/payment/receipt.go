package payment

import (
	"bytes"
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

var (
	// ErrSubmitted means that the attempt already has another receipt.
	ErrSubmitted = errors.New("attempt already has a receipt")
	// ErrAttempt means that the attempt cannot take a receipt any more.
	ErrAttempt = errors.New("attempt is closed")
	// ErrAmount means that another payment changed the amount.
	ErrAmount = errors.New("amount changed")
)

// Target is an attempt of the buyer Actor on an own order.
type Target struct{ Organization, Store, Actor, Order, Attempt string }

// Receipt locks the order and checks that the attempt can take the image with
// this hash. It returns true when the attempt already has it, so a repeated
// request changes nothing. A nil hash accepts any submitted attempt.
func (t Target) Receipt(ctx context.Context, tx pgx.Tx, hash []byte) (Attempt, bool, error) {
	a := Attempt{ID: t.Attempt}
	// The same lock order as StartAttempt and the review of the store.
	var id string
	if err := tx.QueryRow(ctx, `SELECT id::text FROM tezroq.orders WHERE organization_id=$1 AND store_id=$2 AND id::text=$3 AND actor_id=$4 FOR UPDATE`, t.Organization, t.Store, t.Order, t.Actor).Scan(&id); err != nil {
		return a, false, err
	}
	var method string
	var saved []byte
	if err := tx.QueryRow(ctx, `SELECT method,status,amount_minor,currency,receipt_hash,submitted_at,coalesce(reason,''),review_due_at,review_overdue_at FROM tezroq.payment_attempts
 WHERE organization_id=$1 AND store_id=$2 AND order_id=$3 AND actor_id=$4 AND id::text=$5`, t.Organization, t.Store, id, t.Actor, t.Attempt).
		Scan(&method, &a.Status, &a.Minor, &a.Currency, &saved, &a.Submitted, &a.Reason, &a.ReviewDue, &a.ReviewOverdue); err != nil {
		return a, false, err
	}
	switch {
	case method != Transfer:
		return a, false, ErrMethod
	case a.Status == PendingReview && (hash == nil || bytes.Equal(saved, hash)):
		return a, true, nil
	case a.Status == PendingReview:
		return a, false, ErrSubmitted
	case a.Status != "open":
		return a, false, ErrAttempt
	}
	f, err := load(ctx, tx, t.Organization, t.Store, id)
	switch {
	case err != nil:
		return a, false, err
	case f.transferExpired() || f.retryBlocked():
		return a, false, ErrAttempt
	case f.closed():
		return a, false, ErrClosed
	case f.due() == 0:
		return a, false, ErrNothingDue
	case f.due() != a.Minor:
		return a, false, ErrAmount
	}
	return a, false, nil
}

// Submit gives the attempt its receipt and sends it to the review. It records
// no money and does not change the order. The caller keeps the media.
func (t Target) Submit(ctx context.Context, tx pgx.Tx, media string, hash []byte) (Attempt, bool, error) {
	a, done, err := t.Receipt(ctx, tx, hash)
	if err != nil || done {
		return a, false, err
	}
	err = tx.QueryRow(ctx, `WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS at)
 UPDATE tezroq.payment_attempts a SET status='pending_review',receipt_id=$4,receipt_hash=$5,submitted_at=instant.at,
 review_due_at=CASE WHEN o.payment_snapshot ? 'deadlines' THEN instant.at+make_interval(mins=>coalesce((o.payment_snapshot->'deadlines'->>'receipt_review_minutes')::int,1440)) END
 FROM tezroq.orders o,instant
 WHERE (a.organization_id,a.store_id,a.order_id)=(o.organization_id,o.store_id,o.id)
 AND a.organization_id=$1 AND a.store_id=$2 AND a.id::text=$3 AND a.status='open' RETURNING a.status,a.submitted_at,a.review_due_at`, t.Organization, t.Store, t.Attempt, media, hash).Scan(&a.Status, &a.Submitted, &a.ReviewDue)
	return a, err == nil, err
}

// Media returns the image that the buyer sent for the attempt.
func (t Target) Media(ctx context.Context, tx pgx.Tx) (string, error) {
	var id string
	err := tx.QueryRow(ctx, `SELECT receipt_id::text FROM tezroq.payment_attempts
 WHERE organization_id=$1 AND store_id=$2 AND actor_id=$3 AND order_id::text=$4 AND id::text=$5 AND receipt_id IS NOT NULL`, t.Organization, t.Store, t.Actor, t.Order, t.Attempt).Scan(&id)
	return id, err
}
