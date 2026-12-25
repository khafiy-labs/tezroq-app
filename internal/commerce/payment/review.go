package payment

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type reviewRow struct {
	Attempt       string     `json:"attempt_id"`
	Order         string     `json:"order_id"`
	OrderNumber   int64      `json:"order_number"`
	Customer      string     `json:"customer"`
	Amount        int64      `json:"amount_minor,string"`
	Currency      string     `json:"currency"`
	Submitted     time.Time  `json:"submitted_at"`
	ReviewDue     *time.Time `json:"review_due_at,omitempty"`
	ReviewOverdue *time.Time `json:"review_overdue_at,omitempty"`
	Total         int64      `json:"total_minor,string"`
	Advance       int64      `json:"advance_minor,string"`
	Due           int64      `json:"due_minor,string"`
	Status        string     `json:"order_status"`
}

type reviewInput struct {
	Decision         string `json:"decision"`
	Reference        string `json:"reference"`
	Reason           string `json:"reason"`
	NoMoneyConfirmed bool   `json:"no_money_confirmed"`
	ReceivedMinor    *int64 `json:"received_minor,string,omitempty"`
}
type reviewResult struct {
	Attempt          string     `json:"attempt_id"`
	Status           string     `json:"status"`
	Payment          string     `json:"payment_id,omitempty"`
	Reference        string     `json:"-"`
	Reason           string     `json:"-"`
	StockReview      bool       `json:"stock_review"`
	NoMoneyConfirmed bool       `json:"no_money_confirmed,omitempty"`
	RetryUntil       *time.Time `json:"retry_until,omitempty"`
	ReceivedMinor    int64      `json:"received_minor,string,omitempty"`
}

var errDuplicateReceipt = &api.Error{Status: 409, Code: "RECEIPT_DUPLICATE"}
var errReviewChanged = &api.Error{Status: 409, Code: "RECEIPT_CHANGED"}

func reviewFailure(r *http.Request, err error) error {
	if err == nil {
		return nil
	}
	var p *api.Error
	if errors.As(err, &p) {
		return p
	}
	var db *pgconn.PgError
	if errors.As(err, &db) && db.Code == "23505" {
		return errDuplicateReceipt
	}
	return failure(r, err)
}

func (rec Recorder) reviewMember(ctx context.Context, tx pgx.Tx) (access.Member, error) {
	if err := store.Scope(ctx, tx, rec.Actor, rec.Organization, rec.Store); err != nil {
		return access.Member{}, err
	}
	m, err := access.Load(ctx, tx, rec.Organization, rec.Store, rec.Actor)
	if err == nil && !m.Can(access.FinanceRecord, access.Target{}) {
		err = ErrDenied
	}
	return m, err
}

// queue includes only a finance operator's branches, with customer details
// exposed only when that operator can also read the customer.
func (rec Recorder) queue(ctx context.Context, tx pgx.Tx) (any, error) {
	m, err := rec.reviewMember(ctx, tx)
	if err != nil {
		return nil, err
	}
	var branches []string
	if m.Permissions[access.FinanceRecord] == access.ScopeBranch {
		branches = m.BranchList()
	}
	rows, err := tx.Query(ctx, `SELECT a.id::text,a.order_id::text,a.amount_minor,a.currency,a.submitted_at,a.review_due_at,a.review_overdue_at,o.total,o.required_advance,o.status,o.branch_id::text,coalesce(c.display_name,o.recipient_name,''),count(*) OVER()
 FROM tezroq.payment_attempts a JOIN tezroq.orders o ON (a.organization_id,a.store_id,a.order_id)=(o.organization_id,o.store_id,o.id)
 LEFT JOIN tezroq.customer_orders co ON (co.organization_id,co.store_id,co.order_id)=(o.organization_id,o.store_id,o.id)
 LEFT JOIN tezroq.customers c ON (c.organization_id,c.id)=(co.organization_id,co.customer_id)
 WHERE a.organization_id=$1 AND a.store_id=$2 AND a.method='transfer' AND a.status='pending_review' AND a.receipt_id IS NOT NULL
 AND o.branch_id IS NOT NULL AND ($3::uuid[] IS NULL OR o.branch_id=ANY($3))
 ORDER BY (a.review_overdue_at IS NOT NULL) DESC,a.submitted_at,a.id LIMIT 50`, rec.Organization, rec.Store, branches)
	if err != nil {
		return nil, err
	}
	list := []reviewRow{}
	ids := []string{}
	count := 0
	for rows.Next() {
		var row reviewRow
		var branch, customer string
		if err = rows.Scan(&row.Attempt, &row.Order, &row.Amount, &row.Currency, &row.Submitted, &row.ReviewDue, &row.ReviewOverdue, &row.Total, &row.Advance, &row.Status, &branch, &customer, &count); err != nil {
			rows.Close()
			return nil, err
		}
		if m.Can(access.CustomerRead, access.Target{BranchID: branch}) {
			row.Customer = customer
		}
		list = append(list, row)
		ids = append(ids, row.Order)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	if len(ids) > 0 {
		facts, err := loadAll(ctx, tx, rec.Organization, rec.Store, ids)
		if err != nil {
			return nil, err
		}
		numbers, err := orders.Numbers(ctx, tx, rec.Organization, rec.Store, ids)
		if err != nil {
			return nil, err
		}
		for i := range list {
			list[i].OrderNumber = numbers[list[i].Order]
			list[i].Due = facts[list[i].Order].due()
		}
	}
	return map[string]any{"items": list, "pending": count}, nil
}

type reviewTarget struct {
	order, media, status, currency, branch string
	amount                                 int64
	hash                                   []byte
}

// The order lock precedes all receipt, ledger, refund and transition mutations.
func (rec Recorder) reviewTarget(ctx context.Context, tx pgx.Tx, attempt string, lock bool) (reviewTarget, error) {
	var t reviewTarget
	m, err := rec.reviewMember(ctx, tx)
	if err != nil {
		return t, err
	}
	suffix := ""
	if lock {
		suffix = " FOR UPDATE OF o"
	}
	err = tx.QueryRow(ctx, `SELECT a.order_id::text,a.receipt_id::text,a.status,a.currency,a.amount_minor,a.receipt_hash,o.branch_id::text
 FROM tezroq.payment_attempts a JOIN tezroq.orders o ON (a.organization_id,a.store_id,a.order_id)=(o.organization_id,o.store_id,o.id)
 WHERE a.organization_id=$1 AND a.store_id=$2 AND a.id::text=$3 AND a.method='transfer' AND a.receipt_id IS NOT NULL AND o.branch_id IS NOT NULL`+suffix, rec.Organization, rec.Store, attempt).Scan(&t.order, &t.media, &t.status, &t.currency, &t.amount, &t.hash, &t.branch)
	if err != nil {
		return t, err
	}
	if !m.Can(access.FinanceRecord, access.Target{BranchID: t.branch}) {
		return t, ErrDenied
	}
	// A concurrent reviewer could have committed while this transaction waited for
	// the order lock. Refresh the attempt state after that lock.
	if lock {
		err = tx.QueryRow(ctx, "SELECT status FROM tezroq.payment_attempts WHERE organization_id=$1 AND store_id=$2 AND id::text=$3", rec.Organization, rec.Store, attempt).Scan(&t.status)
	}
	return t, err
}

func (rec Recorder) review(ctx context.Context, tx pgx.Tx, attempt string, input reviewInput) (reviewResult, error) {
	var result reviewResult
	input.Reference = strings.ToUpper(strings.TrimSpace(input.Reference))
	input.Reason = strings.TrimSpace(input.Reason)
	if input.Decision == "accepted" {
		if !validRef(input.Reference) || input.Reason != "" || input.NoMoneyConfirmed || (input.ReceivedMinor != nil && *input.ReceivedMinor <= 0) {
			return result, ErrInvalid
		}
	} else if input.Decision == "rejected" {
		if input.ReceivedMinor != nil || input.Reference != "" || input.Reason == "" || utf8.RuneCountInString(input.Reason) > 500 {
			return result, ErrInvalid
		}
	} else {
		return result, ErrInvalid
	}
	t, err := rec.reviewTarget(ctx, tx, attempt, true)
	if err != nil {
		return result, err
	}
	result.Attempt = attempt
	actual := t.amount
	if input.ReceivedMinor != nil {
		actual = *input.ReceivedMinor
	}
	err = tx.QueryRow(ctx, `SELECT rv.decision,coalesce(rv.payment_id::text,''),coalesce(rv.reference,''),coalesce(rv.reason,''),rv.no_money_confirmed,coalesce(p.amount_minor,0) FROM tezroq.receipt_reviews rv LEFT JOIN tezroq.payments p ON (p.organization_id,p.store_id,p.id)=(rv.organization_id,rv.store_id,rv.payment_id) WHERE rv.organization_id=$1 AND rv.store_id=$2 AND rv.attempt_id::text=$3`, rec.Organization, rec.Store, attempt).Scan(&result.Status, &result.Payment, &result.Reference, &result.Reason, &result.NoMoneyConfirmed, &result.ReceivedMinor)
	if err == nil {
		if result.Status != input.Decision || result.Reference != input.Reference || result.Reason != input.Reason || result.NoMoneyConfirmed != input.NoMoneyConfirmed || (input.Decision == "accepted" && result.ReceivedMinor != actual) {
			return result, errReviewChanged
		}
		if err = rec.retryResult(ctx, tx, t.order, &result); err != nil {
			return result, err
		}
		return result, rec.reviewStock(ctx, tx, t.order, &result)
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return result, err
	}
	if t.status != PendingReview {
		return result, errReviewChanged
	}
	if input.Decision == "accepted" {
		f, err := load(ctx, tx, rec.Organization, rec.Store, t.order)
		if err != nil {
			return result, err
		}
		if input.ReceivedMinor == nil && (f.closed() || f.due() != t.amount || t.amount <= 0) {
			return result, errReviewChanged
		}
		// Bank reference uniqueness already exists on payments. A new accepted
		// receipt hash is independently unique in the immutable audit table.
		reason := ""
		if input.ReceivedMinor != nil {
			reason = "Verified bank receipt actual amount"
		}
		result.Payment, err = rec.saveConfirmed(ctx, tx, "receipt/"+attempt, "bank", input.Reference, Amount{t.order, t.currency, actual}, true, reason)
		result.ReceivedMinor = actual
		if err != nil {
			return result, err
		}
	}
	_, err = tx.Exec(ctx, `INSERT INTO tezroq.receipt_reviews(organization_id,store_id,attempt_id,reviewer_id,decision,receipt_hash,payment_id,reference,reason,no_money_confirmed)
 VALUES($1,$2,$3,$4,$5,$6,nullif($7,'')::uuid,nullif($8,''),nullif($9,''),$10)`, rec.Organization, rec.Store, attempt, rec.Actor, input.Decision, t.hash, result.Payment, input.Reference, input.Reason, input.NoMoneyConfirmed)
	if err != nil {
		return result, err
	}
	tag, err := tx.Exec(ctx, `UPDATE tezroq.payment_attempts SET status=$4,reason=nullif($5,'') WHERE organization_id=$1 AND store_id=$2 AND id::text=$3 AND status='pending_review'`, rec.Organization, rec.Store, attempt, input.Decision, input.Reason)
	if err != nil {
		return result, err
	}
	if tag.RowsAffected() != 1 {
		return result, errReviewChanged
	}
	// The history marker does not advance the order. Only the normal state
	// machine can confirm/prepare it after sufficient funds and stock checks.
	if err = orders.ReceiptReviewed(ctx, tx, rec.Organization, rec.Store, t.order, rec.Actor, input.Decision); err != nil {
		return result, err
	}
	result.Status = input.Decision
	result.NoMoneyConfirmed = input.NoMoneyConfirmed
	if input.Decision == Rejected && input.NoMoneyConfirmed {
		if err = rec.automaticRetry(ctx, tx, t.order, attempt); err != nil {
			return result, err
		}
	}
	if err = rec.retryResult(ctx, tx, t.order, &result); err != nil {
		return result, err
	}
	return result, rec.reviewStock(ctx, tx, t.order, &result)
}
func (rec Recorder) reviewStock(ctx context.Context, tx pgx.Tx, order string, result *reviewResult) error {
	return tx.QueryRow(ctx, "SELECT stock_review_at IS NOT NULL FROM tezroq.orders WHERE organization_id=$1 AND store_id=$2 AND id=$3", rec.Organization, rec.Store, order).Scan(&result.StockReview)
}

func registerReviews(router chi.Router, h store.Handler, limited func(http.HandlerFunc) http.HandlerFunc) {
	const root = "/api/v1/stores/{store_id}/payment-receipts"
	seller := func(r *http.Request, user string, s *login.Seller) (Recorder, error) {
		if s.StoreID != chi.URLParam(r, "store_id") {
			return Recorder{}, pgx.ErrNoRows
		}
		return Recorder{s.OrganizationID, s.StoreID, user}, nil
	}
	router.Get(root, limited(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		h.SellerStatus(w, r, false, 200, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
			rec, err := seller(r, user, s)
			if err != nil {
				return nil, reviewFailure(r, err)
			}
			out, err := rec.queue(r.Context(), tx)
			return out, reviewFailure(r, err)
		})
	}))
	router.Get(root+"/{id}/image", limited(func(w http.ResponseWriter, r *http.Request) {
		var rec Recorder
		var t reviewTarget
		_, err := h.SellerTx(r, false, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
			var e error
			rec, e = seller(r, user, s)
			if e != nil {
				return nil, e
			}
			t, e = rec.reviewTarget(r.Context(), tx, chi.URLParam(r, "id"), false)
			return nil, e
		})
		if err != nil {
			store.Fail(w, reviewFailure(r, err))
			return
		}
		out, err := store.SensitiveMediaLinks(r.Context(), h.Media, rec.Organization, rec.Store, t.media)
		if err != nil {
			store.Fail(w, err)
			return
		}
		w.Header().Set("Cache-Control", "private, no-store")
		api.JSON(w, 200, out)
	}))
	router.Post(root+"/{id}/review", limited(func(w http.ResponseWriter, r *http.Request) {
		var b reviewInput
		if !decode(w, r, &b) {
			store.Fail(w, &api.Error{Status: 422, Code: "INVALID_REVIEW"})
			return
		}
		moneyAction(w, r, h, 200, "receipt_review", func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
			rec, err := seller(r, user, s)
			if err != nil {
				return nil, reviewFailure(r, err)
			}
			out, err := rec.review(r.Context(), tx, chi.URLParam(r, "id"), b)
			return out, reviewFailure(r, err)
		})
	}))
}
