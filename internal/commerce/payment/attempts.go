package payment

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// Payment status of an order. It is derived from the receipts, the refunds and
// the last attempt, so it cannot disagree with the journal. It is independent
// of the order status.
const (
	Unpaid        = "unpaid"
	PendingReview = "pending_review"
	Partial       = "partial"
	Paid          = "paid"
	Rejected      = "rejected"
	Refunded      = "refunded"
)

// ErrNothingDue means that the order needs no payment now.
var ErrNothingDue = errors.New("nothing is due")

// facts is everything that decides the payment status of one order.
type facts struct {
	Order, Method, Currency, Timing, Source           string
	Total, Advance                                    int64
	Received, Refunded, Returned                      int64
	Terms                                             *terms
	AttemptID, AttemptStatus                          string
	AttemptMinor                                      int64
	AttemptReason                                     string
	Submitted                                         *time.Time
	PaymentDeadline, ReviewDue, ReviewOverdue         *time.Time
	DeadlineElapsed                                   bool
	RetryUntil                                        *time.Time
	RetryElapsed                                      bool
	SnapshotDeadlines, LatestRejection, RetryVerified bool
	StockReview                                       bool
	ProviderPending, ProviderRefundPending            bool
}

func (f facts) payable() int64 {
	if f.Order == "cancelled" {
		return 0
	}
	return max(0, f.Total-f.Returned)
}
func (f facts) transferExpired() bool {
	initial := f.Method == Transfer || (f.Source == "quote" && f.Method == Click && f.AttemptStatus == "")
	return initial && f.Order == "pending" && f.PaymentDeadline != nil && f.DeadlineElapsed && f.AttemptStatus != PendingReview && f.Received == 0
}
func (f facts) retryBlocked() bool {
	return f.Method == Transfer && !f.closed() && f.SnapshotDeadlines && f.LatestRejection && (f.AttemptStatus == Rejected || f.AttemptStatus == "open") && (f.RetryUntil == nil || f.RetryElapsed)
}
func (f facts) closed() bool { return f.Order == "completed" || f.Order == "cancelled" }

func (f facts) status() string {
	net := f.Received - f.Refunded
	switch {
	case f.Received > 0 && net <= 0:
		return Refunded
	// An order completes only after the full payment. A later partial refund
	// does not make it unpaid.
	case net >= f.Total || (f.Order != "cancelled" && net >= f.payable()) || f.Order == "completed":
		return Paid
	case f.AttemptStatus == PendingReview:
		return PendingReview
	case f.AttemptStatus == Rejected:
		return Rejected
	case net > 0:
		return Partial
	}
	return Unpaid
}

// due is the next payment: the rest of the advance, then the rest of the total.
func (f facts) due() int64 {
	if f.closed() {
		return 0
	}
	net := f.Received - f.Refunded
	if f.Order == "pending" && f.Source == "quote" && f.Timing != "" {
		switch f.Timing {
		case "advance":
			return max(0, min(f.Advance, f.payable())-net)
		case "full":
			return max(0, f.payable()-net)
		case "receipt":
			return 0
		}
	}
	if f.Order == "pending" && net < min(f.Advance, f.payable()) {
		return min(f.Advance, f.payable()) - net
	}
	return max(0, f.payable()-net)
}

// load reads the facts. The caller has the tenant context and has checked that
// the actor may read the order.
func load(ctx context.Context, tx pgx.Tx, org, shop, order string) (facts, error) {
	all, err := loadAll(ctx, tx, org, shop, []string{order})
	if err != nil {
		return facts{}, err
	}
	for _, f := range all {
		return f, nil
	}
	return facts{}, pgx.ErrNoRows
}

// loadAll reads the facts of several orders by order ID.
func loadAll(ctx context.Context, tx pgx.Tx, org, shop string, orders []string) (map[string]facts, error) {
	rows, err := tx.Query(ctx, `SELECT o.id::text,o.status,coalesce(o.payment_method,''),o.currency,o.total,o.required_advance,o.payment_snapshot,coalesce(o.payment_snapshot->>'timing',''),coalesce(o.source,''),
 coalesce((SELECT sum(p.amount_minor) FROM tezroq.payments p WHERE (p.organization_id,p.store_id,p.order_id)=(o.organization_id,o.store_id,o.id)),0)::bigint,
 coalesce((SELECT sum(CASE d.kind WHEN 'refund' THEN d.amount_minor WHEN 'reversal' THEN -d.amount_minor ELSE 0 END)
 FROM tezroq.disbursements d JOIN tezroq.payments p ON (p.organization_id,p.store_id,p.id)=(d.organization_id,d.store_id,d.payment_id)
 WHERE (p.organization_id,p.store_id,p.order_id)=(o.organization_id,o.store_id,o.id)),0)::bigint,
 coalesce((SELECT sum(r.amount_minor) FROM tezroq.order_returns r WHERE (r.organization_id,r.store_id,r.order_id)=(o.organization_id,o.store_id,o.id)),0)::bigint,
 coalesce(a.id::text,''),coalesce(a.status,''),coalesce(a.amount_minor,0),coalesce(a.reason,''),a.submitted_at,a.review_due_at,a.review_overdue_at,
 CASE WHEN (o.payment_method='transfer' OR (o.source='quote' AND o.payment_method='click')) AND o.payment_snapshot ? 'deadlines' THEN h.expires_at END,coalesce(h.expires_at<=clock_timestamp(),false),g.deadline,coalesce(g.deadline<=clock_timestamp(),false),coalesce(o.payment_snapshot ? 'deadlines',false),coalesce(terminal.status='rejected',false),(coalesce(rv.no_money_confirmed,false) OR g.deadline IS NOT NULL),o.stock_review_at IS NOT NULL,
 EXISTS(SELECT FROM tezroq.provider_transactions p JOIN tezroq.payment_attempts pa ON (p.organization_id,p.store_id,p.attempt_id)=(pa.organization_id,pa.store_id,pa.id) WHERE (pa.organization_id,pa.store_id,pa.order_id)=(o.organization_id,o.store_id,o.id) AND p.state='prepared'),
 EXISTS(SELECT FROM tezroq.refund_holds rh JOIN tezroq.payments rp ON (rh.organization_id,rh.store_id,rh.payment_id)=(rp.organization_id,rp.store_id,rp.id) WHERE (rp.organization_id,rp.store_id,rp.order_id)=(o.organization_id,o.store_id,o.id) AND rh.provider_hold AND rh.cancelled_at IS NULL AND NOT EXISTS(SELECT FROM tezroq.disbursements d WHERE (d.organization_id,d.store_id,d.payment_id)=(rh.organization_id,rh.store_id,rh.payment_id) AND d.kind='refund' AND d.source=rh.source))
 FROM tezroq.orders o LEFT JOIN LATERAL (SELECT id,status,amount_minor,reason,submitted_at,review_due_at,review_overdue_at FROM tezroq.payment_attempts x
 WHERE (x.organization_id,x.store_id,x.order_id)=(o.organization_id,o.store_id,o.id) AND x.status<>'cancelled' ORDER BY x.created_at DESC LIMIT 1) a ON true
 LEFT JOIN LATERAL (SELECT id,status FROM tezroq.payment_attempts x WHERE (x.organization_id,x.store_id,x.order_id)=(o.organization_id,o.store_id,o.id) AND x.status IN ('accepted','rejected') ORDER BY x.created_at DESC,x.id DESC LIMIT 1) terminal ON true
 LEFT JOIN tezroq.receipt_reviews rv ON (rv.organization_id,rv.store_id,rv.attempt_id)=(o.organization_id,o.store_id,terminal.id)
 LEFT JOIN LATERAL (SELECT deadline FROM tezroq.transfer_retry_grants g WHERE (g.organization_id,g.store_id,g.attempt_id)=(o.organization_id,o.store_id,terminal.id) AND terminal.status='rejected' ORDER BY g.granted_at DESC,g.id DESC LIMIT 1) g ON true
 LEFT JOIN tezroq.reservations h ON (h.organization_id,h.store_id,h.id)=(o.organization_id,o.store_id,o.reservation_id) AND h.status='active'
 WHERE o.organization_id=$1 AND o.store_id=$2 AND o.id=ANY($3::uuid[])`, org, shop, orders)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]facts{}
	for rows.Next() {
		var id string
		var f facts
		var snapshot []byte
		if err = rows.Scan(&id, &f.Order, &f.Method, &f.Currency, &f.Total, &f.Advance, &snapshot, &f.Timing, &f.Source, &f.Received, &f.Refunded, &f.Returned, &f.AttemptID, &f.AttemptStatus, &f.AttemptMinor, &f.AttemptReason, &f.Submitted, &f.ReviewDue, &f.ReviewOverdue, &f.PaymentDeadline, &f.DeadlineElapsed, &f.RetryUntil, &f.RetryElapsed, &f.SnapshotDeadlines, &f.LatestRejection, &f.RetryVerified, &f.StockReview, &f.ProviderPending, &f.ProviderRefundPending); err != nil {
			return nil, err
		}
		if snapshot != nil {
			if err = json.Unmarshal(snapshot, &f.Terms); err != nil {
				return nil, err
			}
		}
		out[id] = f
	}
	return out, rows.Err()
}

func (f facts) attempt() Attempt {
	return Attempt{ID: f.AttemptID, Status: f.AttemptStatus, Minor: f.AttemptMinor, Currency: f.Currency, Reason: f.AttemptReason, Submitted: f.Submitted, ReviewDue: f.ReviewDue, ReviewOverdue: f.ReviewOverdue}
}

// Summary is the payment state of an order. It has no account number.
type Summary struct {
	Method                *string    `json:"method"`
	Status                string     `json:"status"`
	Due                   int64      `json:"due_minor,string"`
	Paid                  int64      `json:"paid_minor,string"`
	Refunded              int64      `json:"refunded_minor,string"`
	Payable               int64      `json:"payable_minor,string"`
	Returned              int64      `json:"return_approved_minor,string"`
	RefundDue             int64      `json:"refund_due_minor,string"`
	PaymentDeadline       *time.Time `json:"payment_deadline,omitempty"`
	PaymentExpired        bool       `json:"payment_expired,omitempty"`
	RetryBlocked          bool       `json:"retry_blocked,omitempty"`
	RetryUntil            *time.Time `json:"retry_until,omitempty"`
	RetryVerified         bool       `json:"retry_verified,omitempty"`
	Remaining             int64      `json:"remaining_minor,string"`
	Received              int64      `json:"received_minor,string"`
	StockReview           bool       `json:"stock_review,omitempty"`
	ProviderPending       bool       `json:"provider_pending,omitempty"`
	ProviderRefundPending bool       `json:"provider_refund_pending,omitempty"`
}

func (f facts) summary() Summary {
	s := Summary{Status: f.status(), Due: f.due(), Paid: f.Received - f.Refunded, Refunded: f.Refunded, Payable: f.payable(), Returned: f.Returned, RefundDue: max(0, f.Received-f.Refunded-f.payable()), PaymentDeadline: f.PaymentDeadline, PaymentExpired: f.transferExpired(), RetryBlocked: f.retryBlocked(), RetryUntil: f.RetryUntil, RetryVerified: f.RetryVerified, Remaining: max(0, f.payable()-f.Received+f.Refunded), Received: f.Received, StockReview: f.StockReview, ProviderPending: f.ProviderPending, ProviderRefundPending: f.ProviderRefundPending}
	if f.Method != "" {
		s.Method = &f.Method
	}
	return s
}

// OrderSummary describes the payment of an order for a member who may read it.
func OrderSummary(ctx context.Context, tx pgx.Tx, org, shop, order string) (Summary, error) {
	f, err := load(ctx, tx, org, shop, order)
	return f.summary(), err
}

// Summaries is OrderSummary for a list of orders by order ID.
func Summaries(ctx context.Context, tx pgx.Tx, org, shop string, orders []string) (map[string]Summary, error) {
	all, err := loadAll(ctx, tx, org, shop, orders)
	out := make(map[string]Summary, len(all))
	for id, f := range all {
		out[id] = f.summary()
	}
	return out, err
}

// BuyerSummary is Summary with the terms that the order was placed under.
type BuyerSummary struct {
	Summary
	Instruction string   `json:"instruction"`
	Details     *Details `json:"details"`
	Attempt     *Attempt `json:"attempt"`
}

// BuyerOrder describes the payment for the buyer of the order. The account is
// complete only while the buyer has to pay to it.
func BuyerOrder(ctx context.Context, tx pgx.Tx, org, shop, order string) (BuyerSummary, error) {
	f, err := load(ctx, tx, org, shop, order)
	if err != nil {
		return BuyerSummary{}, err
	}
	out := BuyerSummary{Summary: f.summary()}
	if f.AttemptID != "" {
		attempt := f.attempt()
		out.Attempt = &attempt
	}
	if f.Terms != nil {
		out.Instruction = f.Terms.Instruction
		if out.Details = f.Terms.Details; out.Details != nil && (out.Due == 0 || out.PaymentExpired || out.RetryBlocked) {
			out.Details = out.Details.masked()
		}
	}
	return out, nil
}

// Attempt is one try of the buyer to pay. It never means that money came.
type Attempt struct {
	ID       string `json:"attempt_id"`
	Status   string `json:"status"`
	Minor    int64  `json:"amount_minor,string"`
	Currency string `json:"currency"`
	// Reason is why the store refused the receipt.
	Reason        string     `json:"reason"`
	Submitted     *time.Time `json:"submitted_at"`
	ReviewDue     *time.Time `json:"review_due_at,omitempty"`
	ReviewOverdue *time.Time `json:"review_overdue_at,omitempty"`
}

// StartAttempt opens an attempt for the amount that the server calculates. An
// order has at most one live attempt: a repeated or a parallel request gets the
// same one. The order keeps its method and details even if the store changed
// them later. The caller has checked that actor is the buyer.
func StartAttempt(ctx context.Context, tx pgx.Tx, org, shop, actor, order, key string) (Attempt, bool, error) {
	var a Attempt
	if !validRef(key) {
		return a, false, ErrInvalid
	}
	// The order lock also orders this with receipts, refunds and transitions.
	var id string
	err := tx.QueryRow(ctx, `SELECT id::text FROM tezroq.orders WHERE organization_id=$1 AND store_id=$2 AND id::text=$3 AND actor_id=$4 FOR UPDATE`, org, shop, order, actor).Scan(&id)
	if err != nil {
		return a, false, err
	}
	// An unresolved provider attempt is not an invitation to pay again,
	// including a replay of the original start key.
	var uncertain bool
	if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.provider_transactions p JOIN tezroq.payment_attempts a ON (p.organization_id,p.store_id,p.attempt_id)=(a.organization_id,a.store_id,a.id) WHERE a.organization_id=$1 AND a.store_id=$2 AND a.order_id=$3 AND p.state='prepared')`, org, shop, id).Scan(&uncertain); err != nil {
		return a, false, err
	}
	if uncertain {
		return a, false, ErrAttempt
	}
	var prior string
	err = tx.QueryRow(ctx, `SELECT id::text,status,amount_minor,currency,order_id::text,submitted_at,review_due_at,review_overdue_at FROM tezroq.payment_attempts
 WHERE organization_id=$1 AND store_id=$2 AND actor_id=$3 AND request_key=$4`, org, shop, actor, key).Scan(&a.ID, &a.Status, &a.Minor, &a.Currency, &prior, &a.Submitted, &a.ReviewDue, &a.ReviewOverdue)
	if err == nil {
		if prior != id {
			return Attempt{}, false, ErrConflict
		}
		if a.Status == "open" {
			f, e := load(ctx, tx, org, shop, id)
			if e != nil {
				return Attempt{}, false, e
			}
			if f.transferExpired() || f.retryBlocked() {
				return Attempt{}, false, ErrAttempt
			}
		}
		return a, false, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return a, false, err
	}
	f, err := load(ctx, tx, org, shop, id)
	if err != nil {
		return a, false, err
	}
	switch {
	case f.closed():
		return a, false, ErrClosed
	case f.transferExpired() || f.retryBlocked():
		return a, false, ErrAttempt
	case f.Method != Transfer && f.Method != Click:
		return a, false, ErrMethod
	case f.AttemptStatus == PendingReview:
		// The seller must decide first. A second payment could be a duplicate.
		return f.attempt(), false, nil
	case f.due() == 0:
		return a, false, ErrNothingDue
	}
	if f.AttemptStatus == "open" {
		if f.AttemptMinor == f.due() {
			return f.attempt(), false, nil
		}
		// A receipt or a refund changed the amount.
		if _, err = tx.Exec(ctx, `UPDATE tezroq.payment_attempts SET status='cancelled' WHERE organization_id=$1 AND store_id=$2 AND id=$3`, org, shop, f.AttemptID); err != nil {
			return a, false, err
		}
	}
	a = Attempt{Status: "open", Minor: f.due(), Currency: f.Currency}
	err = tx.QueryRow(ctx, `INSERT INTO tezroq.payment_attempts(organization_id,store_id,order_id,actor_id,request_key,method,currency,amount_minor)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id::text`, org, shop, id, actor, key, f.Method, a.Currency, a.Minor).Scan(&a.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		// The same key ran in parallel for another order.
		return Attempt{}, false, ErrConflict
	}
	return a, err == nil, err
}
