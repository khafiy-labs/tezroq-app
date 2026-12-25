package payment

import (
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

const (
	// preparedFor is how long a provider can complete a prepared transaction.
	preparedFor = time.Hour
	// remoteTimeout limits one request to a provider.
	remoteTimeout = 10 * time.Second
)

var (
	// ErrUnavailable means that the provider has no configured remote API.
	ErrUnavailable = errors.New("payment provider is not configured")
	// ErrUnknown means that the provider gave no usable answer. Nothing was
	// assumed. A dispatched refund may only be reconciled, never resent.
	ErrUnknown = errors.New("payment provider state is unknown")
	// ErrRefused is the definite refusal of a refund by the provider.
	ErrRefused = errors.New("payment provider refused the refund")
	// ErrMismatch means that the provider and the store disagree about money.
	// A person has to look at it.
	ErrMismatch = errors.New("payment provider state differs from the store")
)

// Adapter speaks the protocol of one provider. It never touches the database:
// Connection owns the orders, the attempts and the money.
type Adapter interface {
	// Method is the payment method of the orders that the provider settles.
	Method() string
	// Start returns the address where the buyer pays the attempt. The return of
	// the buyer to back proves nothing.
	Start(a Attempt, back string) (string, error)
	// Verify authenticates a callback. A refusal is an answer to the provider.
	Verify(body []byte) (Notice, Refusal)
	// Answer is the JSON that the provider expects.
	Answer(Notice, Outcome) any
	// Status asks the provider about a transaction.
	Status(ctx context.Context, transaction string) (Report, error)
	// Refund returns the whole transaction. Only ErrRefused means that no money
	// moved.
	Refund(ctx context.Context, transaction string) error
}

// Notice is an authentic callback.
type Notice struct {
	Complete bool
	// Failed means that the provider gave up on the payment.
	Failed               bool
	Transaction, Attempt string
	// Prepared is the ID that the answer to the first step had.
	Prepared int64
	Minor    int64
	Currency string
}

// Refusal is why a callback changed no money. Empty means success.
type Refusal string

const (
	RefusedSignature   Refusal = "signature"
	RefusedRequest     Refusal = "request"
	RefusedAction      Refusal = "action"
	RefusedAmount      Refusal = "amount"
	RefusedPaid        Refusal = "paid"
	RefusedAttempt     Refusal = "attempt"
	RefusedTransaction Refusal = "transaction"
	RefusedCancelled   Refusal = "cancelled"
)

// Outcome is the committed result of a callback.
type Outcome struct {
	ID      int64
	Refusal Refusal
}

// Report is what the provider knows about a transaction. State is one of
// TransactionPrepared, TransactionPaid and TransactionCancelled.
type Report struct {
	State, Attempt, Currency string
	// The gateway must verify these against the provider response and account.
	Transaction, Merchant, Service string
	Minor                          int64
}

// States of tezroq.provider_transactions.
const (
	TransactionPrepared  = "prepared"
	TransactionPaid      = "paid"
	TransactionCancelled = "cancelled"
)

// Connection binds an adapter to one store. All of it comes from the server
// configuration, never from a request. Actor is the member who records receipts.
type Connection struct {
	Recorder
	Merchant, Service string
	// Optional branch account restriction; the original order branch is always frozen.
	Branch string
	// Drain keeps callbacks and refunds but denies new prepares. Sandbox only.
	Drain bool
	Adapter
}

// target is an attempt under the lock of its order.
type target struct {
	id, order, status, currency, branch string
	minor                               int64
}

type providerTransaction struct {
	id                                        int64
	attempt, state, merchant, service, branch string
	expired                                   bool
}

// lock takes the order lock first, like receipts, refunds and transitions.
func (c Connection) lock(ctx context.Context, tx pgx.Tx, attempt string) (target, error) {
	var t target
	if err := store.Scope(ctx, tx, c.Actor, c.Organization, c.Store); err != nil {
		return t, err
	}
	err := tx.QueryRow(ctx, `SELECT o.id::text,a.id::text,coalesce(o.branch_id::text,'') FROM tezroq.payment_attempts a
 JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.id)=(a.organization_id,a.store_id,a.order_id)
 WHERE a.organization_id=$1 AND a.store_id=$2 AND a.id::text=$3 AND a.method=$4 FOR UPDATE OF o`, c.Organization, c.Store, attempt, c.Method()).Scan(&t.order, &t.id, &t.branch)
	if err != nil {
		return t, err
	}
	// Another callback could commit while this one waited for the lock.
	err = tx.QueryRow(ctx, `SELECT status,amount_minor,currency FROM tezroq.payment_attempts
 WHERE organization_id=$1 AND store_id=$2 AND id=$3`, c.Organization, c.Store, t.id).Scan(&t.status, &t.minor, &t.currency)
	return t, err
}

func (c Connection) find(ctx context.Context, tx pgx.Tx, transaction string) (providerTransaction, bool, error) {
	var p providerTransaction
	err := tx.QueryRow(ctx, `SELECT id,attempt_id::text,state,created_at+$5::interval<=clock_timestamp(),coalesce(merchant_ref,''),coalesce(service_ref,''),coalesce(branch_ref::text,'') FROM tezroq.provider_transactions
 WHERE organization_id=$1 AND store_id=$2 AND provider=$3 AND transaction_ref=$4`, c.Organization, c.Store, c.Method(), transaction, preparedFor).Scan(&p.id, &p.attempt, &p.state, &p.expired, &p.merchant, &p.service, &p.branch)
	if errors.Is(err, pgx.ErrNoRows) {
		return p, false, nil
	}
	return p, err == nil, err
}

// payable refuses an attempt that must not take money now.
func (c Connection) payable(ctx context.Context, tx pgx.Tx, t target) (Refusal, error) {
	if t.status == "accepted" {
		return RefusedPaid, nil
	}
	f, err := load(ctx, tx, c.Organization, c.Store, t.order)
	switch {
	case err != nil:
		return "", err
	case f.closed() || t.status != "open":
		return RefusedCancelled, nil
	case f.due() == 0:
		return RefusedPaid, nil
	case f.due() != t.minor:
		// A receipt or a refund changed the amount, so the attempt is stale.
		return RefusedCancelled, nil
	}
	return "", nil
}

// configured reports whether the settings of the store still name this
// connection. It guards new payments only.
func (c Connection) configured(ctx context.Context, tx pgx.Tx) (bool, error) {
	if c.Drain {
		return false, nil
	}
	all, err := settings(ctx, tx, c.Organization, c.Store)
	for _, s := range all {
		if s.Method == c.Method() {
			// Explicit branch accounts are trusted sandbox-only server configuration.
			// The store still must have a test account on file. Default store
			// accounts retain the existing exact settings check.
			return s.Test != nil && (c.Branch != "" || *s.Test == provider{c.Merchant, c.Service}), err
		}
	}
	return false, err
}

func (c Connection) branchOK(branch string) bool {
	return branch != "" && (c.Branch == "" || c.Branch == branch)
}
func (c Connection) accountOK(p providerTransaction, branch string) bool {
	return c.branchOK(branch) && p.branch == branch &&
		p.merchant != "" && p.service != "" && p.merchant == c.Merchant && p.service == c.Service
}
func (c Connection) reportOK(report Report, ref string, t target) bool {
	return report.Transaction == ref && report.Merchant == c.Merchant &&
		report.Service == c.Service && report.Attempt == t.id &&
		report.Minor == t.minor && report.Currency == t.currency
}

func (c Connection) cancel(ctx context.Context, tx pgx.Tx, id int64) error {
	_, err := tx.Exec(ctx, `UPDATE tezroq.provider_transactions SET state='cancelled',updated_at=clock_timestamp()
 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND state='prepared'`, c.Organization, c.Store, id)
	return err
}

// settle records the money once and closes the attempt. The caller has the
// order lock and has checked payable.
func (c Connection) settle(ctx context.Context, tx pgx.Tx, t target, id int64, transaction string) error {
	receipt, err := c.save(ctx, tx, c.Method()+"/"+transaction, c.Method(), transaction, Amount{t.order, t.currency, t.minor}, false)
	if err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `UPDATE tezroq.provider_transactions SET state='paid',payment_id=$4,updated_at=clock_timestamp()
 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND state='prepared'`, c.Organization, c.Store, id, receipt)
	if err == nil && tag.RowsAffected() != 1 {
		return ErrConflict
	}
	if err != nil {
		return err
	}
	tag, err = tx.Exec(ctx, `UPDATE tezroq.payment_attempts SET status='accepted' WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND status='open'`, c.Organization, c.Store, t.id)
	if err == nil && tag.RowsAffected() != 1 {
		return ErrConflict
	}
	return err
}

// Handle applies an authentic callback. A repeated callback finds the state of
// the first one. An error means that nothing was committed.
func (c Connection) Handle(ctx context.Context, db *pgxpool.Pool, n Notice) (Outcome, error) {
	var out Outcome
	err := transaction.WithinRetryableTx(ctx, db, func(tx pgx.Tx) (err error) {
		out, err = c.apply(ctx, tx, n)
		return err
	})
	if err != nil {
		return Outcome{}, err
	}
	return out, nil
}

func (c Connection) apply(ctx context.Context, tx pgx.Tx, n Notice) (Outcome, error) {
	refuse := func(why Refusal) (Outcome, error) { return Outcome{Refusal: why}, nil }
	t, err := c.lock(ctx, tx, n.Attempt)
	if errors.Is(err, pgx.ErrNoRows) {
		return refuse(RefusedAttempt)
	}
	if err != nil {
		return Outcome{}, err
	}
	if !c.branchOK(t.branch) {
		return refuse(RefusedRequest)
	}
	if n.Minor != t.minor || n.Currency != t.currency {
		return refuse(RefusedAmount)
	}
	p, known, err := c.find(ctx, tx, n.Transaction)
	if err != nil {
		return Outcome{}, err
	}
	if known && !c.accountOK(p, t.branch) {
		return refuse(RefusedRequest)
	}
	if n.Complete && (!known || p.id != n.Prepared || p.attempt != t.id) {
		return refuse(RefusedTransaction)
	}
	if known && p.attempt != t.id {
		return refuse(RefusedRequest)
	}
	if known && p.state == TransactionPaid {
		return Outcome{p.id, RefusedPaid}, nil
	}
	why, err := c.payable(ctx, tx, t)
	if err != nil {
		return Outcome{}, err
	}
	if why == "" && known && (p.state == TransactionCancelled || p.expired || n.Failed) {
		why = RefusedCancelled
	}
	if why != "" {
		// The provider returns the money of a refused completion, so this
		// transaction can never be paid later.
		if known {
			err = c.cancel(ctx, tx, p.id)
		}
		return Outcome{p.id, why}, err
	}
	if n.Complete {
		return Outcome{ID: p.id}, c.settle(ctx, tx, t, p.id, n.Transaction)
	}
	if known {
		return Outcome{ID: p.id}, nil
	}
	if n.Failed {
		return refuse(RefusedCancelled)
	}
	if ok, err := c.configured(ctx, tx); err != nil || !ok {
		return Outcome{Refusal: RefusedRequest}, err
	}
	var id int64
	err = tx.QueryRow(ctx, `INSERT INTO tezroq.provider_transactions(organization_id,store_id,provider,transaction_ref,attempt_id,merchant_ref,service_ref,branch_ref)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`, c.Organization, c.Store, c.Method(), n.Transaction, t.id, c.Merchant, c.Service, t.branch).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		// The same transaction ran in parallel for another order.
		return refuse(RefusedRequest)
	}
	return Outcome{ID: id}, err
}

func (c Connection) status(ctx context.Context, transaction string) (Report, error) {
	ctx, stop := context.WithTimeout(ctx, remoteTimeout)
	defer stop()
	report, err := c.Status(ctx, transaction)
	if err != nil && !errors.Is(err, ErrUnavailable) {
		err = errors.Join(ErrUnknown, err)
	}
	return report, err
}

// Reconcile asks the provider about a transaction whose completion did not
// arrive and applies the answer. It returns the state in the store. Without an
// answer nothing changes.
func (c Connection) Reconcile(ctx context.Context, db *pgxpool.Pool, ref string) (string, error) {
	// Never query the gateway for a transaction outside this account/store.
	var expected string
	err := transaction.WithinRetryableTx(ctx, db, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, c.Actor, c.Organization, c.Store); err != nil {
			return err
		}
		p, known, err := c.find(ctx, tx, ref)
		if err != nil {
			return err
		}
		if !known {
			return pgx.ErrNoRows
		}
		if !c.accountOK(p, p.branch) {
			return ErrMismatch
		}
		expected = p.attempt
		return nil
	})
	if err != nil {
		return "", err
	}
	report, err := c.status(ctx, ref)
	if err != nil {
		return "", err
	}
	var state string
	err = transaction.WithinRetryableTx(ctx, db, func(tx pgx.Tx) error {
		t, err := c.lock(ctx, tx, expected)
		if err != nil {
			return err
		}
		p, known, err := c.find(ctx, tx, ref)
		if err != nil {
			return err
		}
		if !known {
			return pgx.ErrNoRows
		}
		if p.attempt != t.id || !c.accountOK(p, t.branch) || !c.reportOK(report, ref, t) {
			return ErrMismatch
		}
		state = p.state
		switch {
		case report.State == p.state, report.State == TransactionPrepared && p.state == TransactionCancelled:
			return nil
		case p.state != TransactionPrepared:
			return ErrMismatch
		case report.State == TransactionCancelled:
			state = TransactionCancelled
			return c.cancel(ctx, tx, p.id)
		case report.State != TransactionPaid:
			return ErrUnknown
		}
		// The provider has the money, so the age of the transaction is no reason
		// to refuse it.
		why, err := c.payable(ctx, tx, t)
		if err != nil {
			return err
		}
		if why != "" {
			return ErrMismatch
		}
		state = TransactionPaid
		return c.settle(ctx, tx, t, p.id, ref)
	})
	if err != nil {
		return "", err
	}
	return state, nil
}

// Return sends a whole receipt back once. The durable claim commits before
// network I/O. After dispatch (even if we crash before sending), only a matching
// cancelled report can confirm it; a paid/unknown report never triggers resend.
func (c Connection) Return(ctx context.Context, db *pgxpool.Pool, rec Recorder, receipt, source, reason string) (string, error) {
	if rec.Organization != c.Organization || rec.Store != c.Store {
		return "", ErrDenied
	}
	d := Disbursement{Kind: "refund", Payment: receipt, Source: source, Reason: reason}
	var ref, id string
	var t target
	var done, dispatched bool
	run := func(ctx context.Context, mode postingMode) error {
		return transaction.WithinRetryableTx(ctx, db, func(tx pgx.Tx) (err error) {
			id, err = rec.post(ctx, tx, d, mode)
			return err
		})
	}
	err := transaction.WithinRetryableTx(ctx, db, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, rec.Actor, rec.Organization, rec.Store); err != nil {
			return err
		}
		var p providerTransaction
		err := tx.QueryRow(ctx, `SELECT p.transaction_ref,p.attempt_id::text,r.amount_minor,r.currency,
 coalesce(p.merchant_ref,''),coalesce(p.service_ref,''),coalesce(p.branch_ref::text,''),o.branch_id::text,
 EXISTS(SELECT FROM tezroq.disbursements d WHERE d.organization_id=$1 AND d.store_id=$2 AND d.kind='refund' AND d.source=$5)
 FROM tezroq.payments r JOIN tezroq.provider_transactions p ON (p.organization_id,p.store_id,p.payment_id)=(r.organization_id,r.store_id,r.id)
 JOIN tezroq.orders o ON (r.organization_id,r.store_id,r.order_id)=(o.organization_id,o.store_id,o.id)
 WHERE r.organization_id=$1 AND r.store_id=$2 AND r.id::text=$3 AND r.method=$4 AND p.provider=$4 AND p.state='paid'`,
			rec.Organization, rec.Store, receipt, c.Method(), source).Scan(&ref, &t.id, &t.minor, &t.currency, &p.merchant, &p.service, &p.branch, &t.branch, &done)
		if err != nil {
			return err
		}
		if !c.accountOK(p, t.branch) {
			return ErrMismatch
		}
		d.Minor = t.minor
		id, err = rec.post(ctx, tx, d, providerHold)
		if err != nil || done {
			return err
		}
		return tx.QueryRow(ctx, `SELECT provider_dispatched_at IS NOT NULL FROM tezroq.refund_holds
 WHERE organization_id=$1 AND store_id=$2 AND source=$3 AND provider_hold`, rec.Organization, rec.Store, source).Scan(&dispatched)
	})
	if err != nil || done {
		return id, err
	}
	report, err := c.status(ctx, ref)
	if err != nil {
		return "", err
	}
	if !c.reportOK(report, ref, t) {
		return "", ErrMismatch
	}
	switch report.State {
	case TransactionCancelled:
		if !dispatched {
			// A cancellation predating our dispatch is not evidence of our refund.
			return "", ErrMismatch
		}
	case TransactionPaid:
		if dispatched {
			return "", ErrUnknown
		}
		// Atomic exclusive claim under the order lock. Retryable transaction
		// contains only database operations, never the external call.
		var claimed bool
		err = transaction.WithinRetryableTx(ctx, db, func(tx pgx.Tx) error {
			if _, err := rec.post(ctx, tx, d, providerHold); err != nil {
				return err
			}
			tag, err := tx.Exec(ctx, `UPDATE tezroq.refund_holds SET provider_dispatched_at=clock_timestamp()
 WHERE organization_id=$1 AND store_id=$2 AND source=$3 AND provider_hold
 AND provider_dispatched_at IS NULL AND cancelled_at IS NULL`, rec.Organization, rec.Store, source)
			claimed = err == nil && tag.RowsAffected() == 1
			return err
		})
		if err != nil {
			return "", err
		}
		if !claimed {
			return "", ErrUnknown
		}
		remote, stop := context.WithTimeout(ctx, remoteTimeout)
		err = c.Refund(remote, ref)
		stop()
		if errors.Is(err, ErrRefused) {
			return "", errors.Join(err, run(context.WithoutCancel(ctx), providerCancel))
		}
		if err != nil {
			return "", errors.Join(ErrUnknown, err)
		}
		// Even a successful transport reply must be supported by an exact
		// authenticated report before journalling money.
		report, err = c.status(context.WithoutCancel(ctx), ref)
		if err != nil {
			return "", err
		}
		if !c.reportOK(report, ref, t) {
			return "", ErrMismatch
		}
		if report.State != TransactionCancelled {
			return "", ErrUnknown
		}
	default:
		return "", ErrUnknown
	}
	if err = run(context.WithoutCancel(ctx), providerConfirm); err != nil {
		return "", err
	}
	return id, nil
}

// registerProviders mounts a route per protocol, not one route per account.
// The declared service is a routing hint only. Verify authenticates the exact
// selected account before any order or payment mutation.
func registerProviders(router chi.Router, h store.Handler, connections []Connection, limited func(http.HandlerFunc) http.HandlerFunc) {
	groups := map[string][]Connection{}
	for _, c := range connections {
		groups[c.Method()] = append(groups[c.Method()], c)
	}
	for method, group := range groups {
		router.Post("/api/v1/webhooks/payments/"+method+"/{merchant_ref}", limited(func(w http.ResponseWriter, r *http.Request) {
			var merchant []Connection
			for _, c := range group {
				if c.Merchant == chi.URLParam(r, "merchant_ref") {
					merchant = append(merchant, c)
				}
			}
			if len(merchant) == 0 {
				problem(r, 404, "").WriteError(w)
				return
			}
			body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16384))
			if err != nil {
				problem(r, 422, "").WriteError(w)
				return
			}
			form, err := url.ParseQuery(string(body))
			var chosen []Connection
			if err == nil && len(form["service_id"]) == 1 {
				for _, c := range merchant {
					if c.Service == form.Get("service_id") {
						chosen = append(chosen, c)
					}
				}
			}
			if len(chosen) != 1 {
				api.JSON(w, 200, merchant[0].Answer(Notice{}, Outcome{Refusal: RefusedRequest}))
				return
			}
			c := chosen[0]
			n, why := c.Verify(body)
			out := Outcome{Refusal: why}
			if why == "" {
				if out, err = c.Handle(r.Context(), h.DB, n); err != nil {
					// No protocol refusal for an unknown internal outcome.
					log.Print("payment callback failed: " + c.Method())
					w.Header().Set("Retry-After", strconv.Itoa(5))
					problem(r, 503, "").WriteError(w)
					return
				}
			}
			api.JSON(w, 200, c.Answer(n, out))
		}))
	}
}
