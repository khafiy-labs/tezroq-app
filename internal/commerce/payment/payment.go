// Package payment records receipts inside the caller's transaction.
// Roll back on any error. No adapter contacts a payment network.
package payment

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

var (
	ErrInvalid  = errors.New("invalid or unconfirmed receipt")
	ErrConflict = errors.New("payment reference conflict or amount exceeds balance")
	ErrDenied   = errors.New("payment permission required")
	ErrClosed   = errors.New("order is cancelled or completed")
)

// Recorder is built from trusted tenant and operator context.
type Recorder struct{ Organization, Store, Actor string }
type Amount struct {
	Order, Currency string
	Minor           int64
}
type Manual struct {
	Amount
	Method, Reference string
	Confirmed         bool
}

func (r Recorder) Record(ctx context.Context, tx pgx.Tx, key string, m Manual) (string, error) {
	if strings.HasPrefix(key, "receipt/") || strings.HasPrefix(key, Click+"/") || !m.Confirmed || (m.Method != "cash" && m.Method != "bank") {
		return "", ErrInvalid
	}
	if m.Method == "bank" {
		m.Reference = strings.ToUpper(strings.TrimSpace(m.Reference))
	}
	return r.save(ctx, tx, key, m.Method, m.Reference, m.Amount, false)
}

// RecordActual records only explicitly verified real cash/bank money. It
// does not charge a customer, restore a reservation or reopen a closed order.
func (r Recorder) RecordActual(ctx context.Context, tx pgx.Tx, key string, m Manual, reason string) (string, error) {
	reason = strings.TrimSpace(reason)
	if strings.HasPrefix(key, "receipt/") || strings.HasPrefix(key, Click+"/") || !m.Confirmed || (m.Method != "cash" && m.Method != "bank") || reason == "" || utf8.RuneCountInString(reason) > 500 {
		return "", ErrInvalid
	}
	if m.Method == "bank" {
		m.Reference = strings.ToUpper(strings.TrimSpace(m.Reference))
	}
	return r.saveConfirmed(ctx, tx, key, m.Method, m.Reference, m.Amount, false, reason)
}

// Fake uses the store UUID as merchant and a per-store sandbox secret.
// Expected amount and order come from the trusted payment intent.
type Fake struct {
	Recorder
	Secret []byte
}
type Event struct {
	Amount
	Merchant, Transaction, Status string
}

func (f Fake) Sign(e Event) []byte {
	b, _ := json.Marshal(e)
	mac := hmac.New(sha256.New, f.Secret)
	mac.Write(b)
	return mac.Sum(nil)
}
func (f Fake) valid(expected Amount, e Event, sig []byte) bool {
	return len(f.Secret) >= 32 && e.Merchant == f.Store && e.Amount == expected && e.Status == "succeeded" && hmac.Equal(sig, f.Sign(e))
}
func (f Fake) Callback(ctx context.Context, tx pgx.Tx, expected Amount, e Event, sig []byte) (string, error) {
	if !f.valid(expected, e, sig) {
		return "", ErrInvalid
	}
	return f.save(ctx, tx, e.Transaction, "fake", e.Transaction, e.Amount, false)
}
func validRef(v string) bool {
	return len(v) > 0 && len(v) <= 128 && strings.TrimSpace(v) == v && utf8.ValidString(v)
}
func (r Recorder) save(ctx context.Context, t pgx.Tx, key, method, source string, a Amount, receiptReview bool) (string, error) {
	return r.saveConfirmed(ctx, t, key, method, source, a, receiptReview, "")
}

func (r Recorder) saveConfirmed(ctx context.Context, t pgx.Tx, key, method, source string, a Amount, receiptReview bool, actualReason string) (string, error) {
	return r.saveScoped(ctx, t, key, method, source, a, receiptReview, actualReason, false)
}

// RecordCourierCash is restricted to the explicitly authorized courier of a
// delivered internal task. It writes the same immutable buyer receipt as an
// ordinary cash collection, never a second receipt at cashier settlement.
func (r Recorder) RecordCourierCash(ctx context.Context, t pgx.Tx, key, source string, a Amount) (string, error) {
	return r.saveScoped(ctx, t, key, "cash", source, a, false, "", true)
}

func (r Recorder) saveScoped(ctx context.Context, t pgx.Tx, key, method, source string, a Amount, receiptReview bool, actualReason string, courierCash bool) (string, error) {
	if !validRef(key) || !validRef(source) || a.Minor <= 0 {
		return "", ErrInvalid
	}
	org, shop, actor := r.Organization, r.Store, r.Actor
	if err := store.Scope(ctx, t, actor, org, shop); err != nil {
		return "", err
	}
	m, err := access.Load(ctx, t, org, shop, actor)
	if err != nil {
		return "", err
	}
	var branch, currency, status string
	var total int64
	err = t.QueryRow(ctx, `SELECT branch_id,currency,total,status FROM tezroq.orders
 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND branch_id IS NOT NULL FOR UPDATE`, org, shop, a.Order).Scan(&branch, &currency, &total, &status)
	if err != nil {
		return "", err
	}
	if courierCash {
		var authorized bool
		if err = t.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.courier_fulfillments f JOIN tezroq.orders o
 ON (o.organization_id,o.store_id,o.id)=(f.organization_id,f.store_id,f.order_id)
 WHERE f.organization_id=$1 AND f.store_id=$2 AND f.order_id=$3 AND f.assignee=$4 AND f.status='delivered'
 AND f.cash_authorized AND o.payment_method='cash')`, org, shop, a.Order, actor).Scan(&authorized); err != nil {
			return "", err
		}
		if !authorized || m.Role != "courier" || !m.Can(access.DeliveryUpdate, access.Target{BranchID: branch, AssigneeID: actor}) {
			return "", ErrDenied
		}
	} else if !m.Can(access.FinanceRecord, access.Target{BranchID: branch}) {
		return "", ErrDenied
	}
	if currency != a.Currency {
		return "", ErrInvalid
	}
	// Serialize a bank reference across orders and actors. Older records may
	// contain lowercase references; compare canonically without rewriting history.
	if method == "bank" || method == "cash" {
		if _, err = t.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))", shop+"/"+method+"/"+source); err != nil {
			return "", err
		}
	}
	var id string
	var same bool
	err = t.QueryRow(ctx, `SELECT id,order_id=$4 AND amount_minor=$5 AND method=$6 AND (source=$7 OR $6='bank' AND upper(source)=$7) AND coalesce(actual_reason,'')=$9
 FROM tezroq.payments WHERE organization_id=$1 AND store_id=$2 AND
 ((method='fake' AND $6='fake' AND source=$7) OR
 (method<>'fake' AND $6<>'fake' AND actor_id=$3 AND request_key=$8))`, org, shop, actor, a.Order, a.Minor, method, source, key, actualReason).Scan(&id, &same)
	if err == nil {
		if !same || receiptReview {
			return "", ErrConflict
		}
		return id, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	if method == "bank" {
		var used bool
		if err = t.QueryRow(ctx, "SELECT EXISTS(SELECT FROM tezroq.payments WHERE organization_id=$1 AND store_id=$2 AND method='bank' AND upper(source)=$3)", org, shop, source).Scan(&used); err != nil {
			return "", err
		}
		if used {
			return "", ErrConflict
		}
	}
	if method == "cash" {
		// A different idempotency key cannot claim a receipt number already
		// used. Replays of the original key returned above, even after close.
		var used bool
		if err = t.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.payments WHERE organization_id=$1 AND store_id=$2 AND method='cash' AND source=$3)`, org, shop, source).Scan(&used); err != nil {
			return "", err
		}
		if used {
			return "", ErrConflict
		}
	}
	// A replay above still returns the receipt recorded before the order closed.
	// The order row lock keeps a concurrent transition from closing it mid-insert.
	if actualReason == "" && (status == "cancelled" || status == "completed") {
		return "", ErrClosed
	}
	// Do not accept a normal second method while a provider payment is
	// uncertain. RecordActual documents independently verified money, never
	// initiates a charge, and remains the explicit reconciliation escape hatch.
	if method != Click && actualReason == "" {
		var unknown bool
		if err = t.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.provider_transactions p JOIN tezroq.payment_attempts a
 ON (p.organization_id,p.store_id,p.attempt_id)=(a.organization_id,a.store_id,a.id)
 WHERE a.organization_id=$1 AND a.store_id=$2 AND a.order_id=$3 AND p.state='prepared')`, org, shop, a.Order).Scan(&unknown); err != nil {
			return "", err
		}
		if unknown {
			return "", ErrConflict
		}
	}
	if !receiptReview && method != "fake" {
		var pending bool
		if err = t.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.payment_attempts WHERE organization_id=$1 AND store_id=$2 AND order_id=$3 AND method='transfer' AND status='pending_review')`, org, shop, a.Order).Scan(&pending); err != nil {
			return "", err
		}
		if pending {
			return "", ErrConflict
		}
	}

	var expected *int64
	var recordedStatus *string
	if actualReason != "" {
		if status == "draft" || (method != "cash" && method != "bank") {
			return "", ErrInvalid
		}
		f, err := load(ctx, t, org, shop, a.Order)
		if err != nil {
			return "", err
		}
		if a.Minor > math.MaxInt64-f.Received {
			return "", ErrConflict
		}
		amount := f.due()
		expected = &amount
		recordedStatus = &status
	}
	var returned int64
	if err = t.QueryRow(ctx, `SELECT coalesce(sum(amount_minor),0)::bigint FROM tezroq.order_returns WHERE organization_id=$1 AND store_id=$2 AND order_id=$3`, org, shop, a.Order).Scan(&returned); err != nil {
		return "", err
	}
	total = max(0, total-returned)
	err = t.QueryRow(ctx, `INSERT INTO tezroq.payments
 (organization_id,store_id,actor_id,order_id,amount_minor,method,source,request_key,currency,actual_reason,expected_now_minor,order_status_at_receipt)
 SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,nullif($11,''),$12::bigint,$13::text
 WHERE $11<>'' OR (SELECT coalesce(sum(p.amount_minor-coalesce((SELECT sum(CASE d.kind WHEN 'refund' THEN d.amount_minor WHEN 'reversal' THEN -d.amount_minor ELSE 0 END)
 FROM tezroq.disbursements d WHERE d.payment_id=p.id AND d.organization_id=$1 AND d.store_id=$2),0)),0) FROM tezroq.payments p
 WHERE organization_id=$1 AND store_id=$2 AND order_id=$4) <= $10::bigint
 ON CONFLICT DO NOTHING RETURNING id`, org, shop, actor, a.Order, a.Minor, method, source, key, currency, total-a.Minor, actualReason, expected, recordedStatus).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrConflict
	}
	if err != nil {
		return "", err
	}
	if err = outbox.Publish(ctx, t, org, shop, "payment.recorded.v1", a.Order); err != nil {
		return "", err
	}
	// Under the order lock, cover both sides of the expiry sweep. A second
	// installment must not enqueue another task while review is pending.
	return id, orders.RequireStockReview(ctx, t, org, shop, a.Order)
}
