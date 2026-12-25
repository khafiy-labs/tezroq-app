// Package quote runs individual quotes: requested → quoted → accepted →
// converted, or rejected or expired. A new version supersedes the previous
// one, only the current version can be accepted, and accepting it creates
// one order. Paying the required advance confirms the order, which converts
// the quote and opens one production task.
package quote

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

var (
	ErrNotFound = errors.New("quote not found")
	ErrDenied   = errors.New("permission required")
	ErrInvalid  = errors.New("invalid quote")
	// ErrStale means the version is not the current one or the quote moved on.
	ErrStale   = errors.New("quote version is not current")
	ErrExpired = errors.New("quote expired")
	// ErrOffers means that the store sends and takes no offers now.
	ErrOffers       = errors.New("the store takes no offers")
	ErrBuyerConsent = errors.New("the buyer must accept the version")
	// ErrUnavailable tells a buyer that the store cannot take one more order now.
	ErrUnavailable = errors.New("the store takes no new order")
)

// Service acts for one operator in one store.
type Service struct{ Organization, Store, Actor string }

// Offer is one priced version of a quote.
type Offer struct {
	Total          int64     `json:"total_minor"`
	AdvancePercent int       `json:"advance_percent"`
	ValidUntil     time.Time `json:"valid_until"`
}

// Quote is the current state of a quote.
type Quote struct {
	ID            string     `json:"id"`
	Status        string     `json:"status"`
	Version       int        `json:"version"`
	Contact       string     `json:"contact"`
	Request       string     `json:"request"`
	OrderID       *string    `json:"order_id"`
	Total         *int64     `json:"total_minor"`
	Currency      *string    `json:"currency"`
	Advance       *int64     `json:"required_advance_minor"`
	ValidUntil    *time.Time `json:"valid_until"`
	Production    *string    `json:"production_task_id"`
	InquiryID     *string    `json:"inquiry_id,omitempty"`
	buyerTelegram *string
}

// Advance is the required advance in minor units, rounded half up.
func Advance(total int64, percent int) int64 {
	p := int64(percent)
	return total/100*p + (total%100*p+50)/100
}

// scope sets the tenant context and checks the action on the warehouse's branch.
func (s Service) scope(ctx context.Context, tx pgx.Tx, action access.Action, warehouse string) error {
	if err := store.Scope(ctx, tx, s.Actor, s.Organization, s.Store); err != nil {
		return err
	}
	m, err := access.Load(ctx, tx, s.Organization, s.Store, s.Actor)
	if err != nil {
		return err
	}
	var branch string
	err = tx.QueryRow(ctx, `SELECT branch_id FROM tezroq.warehouses WHERE organization_id=$1 AND store_id=$2 AND id=$3`, s.Organization, s.Store, warehouse).Scan(&branch)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrInvalid
	}
	if err != nil {
		return err
	}
	if !m.Can(action, access.Target{BranchID: branch}) {
		return ErrDenied
	}
	return nil
}

// lock loads the quote under a row lock after the access check.
func (s Service) lock(ctx context.Context, tx pgx.Tx, id string, action access.Action) (q Quote, warehouse string, err error) {
	if err = store.Scope(ctx, tx, s.Actor, s.Organization, s.Store); err != nil {
		return
	}
	err = tx.QueryRow(ctx, `SELECT id::text,status,version,contact,request,order_id::text,warehouse_id::text,inquiry_id::text,buyer_telegram FROM tezroq.quotes
 WHERE organization_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE`, s.Organization, s.Store, id).
		Scan(&q.ID, &q.Status, &q.Version, &q.Contact, &q.Request, &q.OrderID, &warehouse, &q.InquiryID, &q.buyerTelegram)
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	if err == nil {
		err = s.scope(ctx, tx, action, warehouse)
	}
	return
}

// Request records a buyer's request for an individual price.
func (s Service) Request(ctx context.Context, tx pgx.Tx, warehouse, contact, request string) (string, error) {
	if strings.TrimSpace(contact) == "" || strings.TrimSpace(request) == "" || len(request) > 4000 {
		return "", ErrInvalid
	}
	if err := s.scope(ctx, tx, access.OrderCreate, warehouse); err != nil {
		return "", err
	}
	sales, err := store.HoldSales(ctx, tx, s.Organization, s.Store)
	if err != nil {
		return "", err
	}
	if !sales.Inquiries() {
		return "", store.ErrClosed
	}
	// A direct live store handles consultations as chat only, not quote objects.
	// An inquiry-only store can collect a request without offering any price.
	if sales.State == store.Live && !sales.Quote() {
		return "", ErrOffers
	}
	var id string
	err = tx.QueryRow(ctx, `INSERT INTO tezroq.quotes(organization_id,store_id,warehouse_id,contact,request,actor_id)
 VALUES($1,$2,$3,$4,$5,$6) RETURNING id::text`, s.Organization, s.Store, warehouse, contact, request, s.Actor).Scan(&id)
	return id, err
}

// Quote adds a new version. expected is the version the seller saw; the new
// version supersedes every earlier one.
func (s Service) Quote(ctx context.Context, tx pgx.Tx, id string, expected int, o Offer) (int, error) {
	if o.Total <= 0 || o.AdvancePercent < 0 || o.AdvancePercent > 100 || !o.ValidUntil.After(time.Now()) {
		return 0, ErrInvalid
	}
	q, _, err := s.lock(ctx, tx, id, access.OrderCreate)
	if err != nil {
		return 0, err
	}
	if q.buyerTelegram != nil {
		return 0, ErrBuyerConsent
	}
	if q.Version != expected || (q.Status != "requested" && q.Status != "quoted") {
		return 0, ErrStale
	}
	if err := s.offers(ctx, tx); err != nil {
		return 0, err
	}
	next := q.Version + 1
	_, err = tx.Exec(ctx, `INSERT INTO tezroq.quote_versions(organization_id,store_id,quote_id,version,total,currency,advance_percent,valid_until,actor_id)
 SELECT $1,$2,$3,$4,$5,currency,$6,$7,$8 FROM tezroq.stores WHERE organization_id=$1 AND id=$2`,
		s.Organization, s.Store, id, next, o.Total, o.AdvancePercent, o.ValidUntil, s.Actor)
	if err != nil {
		return 0, err
	}
	_, err = tx.Exec(ctx, `UPDATE tezroq.quotes SET status='quoted',version=$4 WHERE organization_id=$1 AND store_id=$2 AND id=$3`, s.Organization, s.Store, id, next)
	return next, err
}

// offers refuses a new commitment unless the store is live and sells by a quote.
func (s Service) offers(ctx context.Context, tx pgx.Tx) error {
	sales, err := store.HoldSales(ctx, tx, s.Organization, s.Store)
	if err == nil && !sales.Offers() {
		err = ErrOffers
	}
	return err
}

// Reject closes a quote that was not accepted.
func (s Service) Reject(ctx context.Context, tx pgx.Tx, id string, expected int) error {
	q, _, err := s.lock(ctx, tx, id, access.OrderCreate)
	if err != nil {
		return err
	}
	if q.Version != expected || (q.Status != "requested" && q.Status != "quoted") {
		return ErrStale
	}
	_, err = tx.Exec(ctx, `UPDATE tezroq.quotes SET status='rejected' WHERE organization_id=$1 AND store_id=$2 AND id=$3`, s.Organization, s.Store, id)
	return err
}

// Accept accepts version of the quote and returns its order. Accepting the
// accepted version again returns the same order; an earlier version or an
// expired quote is refused.
func (s Service) Accept(ctx context.Context, tx pgx.Tx, id string, version int) (string, error) {
	q, warehouse, err := s.lock(ctx, tx, id, access.OrderCreate)
	if err != nil {
		return "", err
	}
	if version != q.Version {
		return "", ErrStale
	}
	if q.OrderID != nil {
		return *q.OrderID, nil
	}
	if q.Status != "quoted" {
		return "", ErrStale
	}
	if err := s.offers(ctx, tx); err != nil {
		return "", err
	}
	if q.buyerTelegram != nil {
		return "", ErrBuyerConsent
	}
	var o Offer
	var currency string
	var live bool
	err = tx.QueryRow(ctx, `SELECT total,currency,advance_percent,valid_until,valid_until>clock_timestamp() FROM tezroq.quote_versions
 WHERE organization_id=$1 AND store_id=$2 AND quote_id=$3 AND version=$4`, s.Organization, s.Store, id, version).
		Scan(&o.Total, &currency, &o.AdvancePercent, &o.ValidUntil, &live)
	if err != nil {
		return "", err
	}
	if !live {
		return "", ErrExpired
	}
	key := fmt.Sprintf("quote/%s/%d", id, version)
	hash := sha256.Sum256([]byte(key))
	var branch string
	var settingsVersion int64
	err = tx.QueryRow(ctx, `SELECT branch_id::text,
 coalesce((SELECT max(version) FROM tezroq.settings_versions WHERE organization_id=$1 AND store_id=$2),0)
 FROM tezroq.warehouses WHERE organization_id=$1 AND store_id=$2 AND id=$3`, s.Organization, s.Store, warehouse).Scan(&branch, &settingsVersion)
	if err != nil {
		return "", err
	}
	// The order waits for its advance on an empty hold: made-to-order work
	// reserves no stock lines.
	terms, err := policy.Active(ctx, tx, s.Organization, s.Store)
	if err != nil {
		return "", err
	}
	duration := time.Duration(terms.Terms.EffectiveDeadlines().IndividualPayment) * time.Minute
	if o.AdvancePercent == 0 {
		duration = time.Duration(terms.Terms.EffectiveDeadlines().CashHold) * time.Minute
	}
	member, err := access.Load(ctx, tx, s.Organization, s.Store, s.Actor)
	if err != nil {
		return "", err
	}
	if err := plan.Authorize(ctx, tx, s.Organization, s.Store, plan.Check{Action: plan.PlaceOrder, Member: &member}); err != nil {
		return "", err
	}
	hold, err := inventory.HoldOrder(ctx, tx, s.Actor, s.Organization, s.Store, hash[:], duration)
	if err != nil {
		return "", err
	}
	order, err := orders.Place(ctx, tx, s.Organization, s.Store, orders.Order{
		Actor: s.Actor, Key: key, Hash: hash[:], Contact: q.Contact, Currency: currency, Total: o.Total, Advance: Advance(o.Total, o.AdvancePercent),
		Reservation: hold, Source: "quote", PolicyVersion: settingsVersion, PricingRevision: key, Branch: branch, Reason: "quote",
	})
	if err != nil {
		return "", err
	}
	_, err = tx.Exec(ctx, `UPDATE tezroq.quotes SET status='accepted',order_id=$4 WHERE organization_id=$1 AND store_id=$2 AND id=$3`, s.Organization, s.Store, id, order)
	return order, err
}

// Get returns the quote and its current version.
func (s Service) Get(ctx context.Context, tx pgx.Tx, id string) (Quote, error) {
	q, _, err := s.lock(ctx, tx, id, access.OrderRead)
	if err != nil {
		return q, err
	}
	m, err := access.Load(ctx, tx, s.Organization, s.Store, s.Actor)
	if err != nil {
		return q, err
	}
	if !m.Allows(access.CustomerRead) {
		q.Contact = ""
	}
	if q.Version == 0 {
		return q, nil
	}
	var o Offer
	var currency string
	var agreedDue *int64
	err = tx.QueryRow(ctx, `SELECT total,currency,advance_percent,valid_until,(agreement->>'due_minor')::bigint FROM tezroq.quote_versions
 WHERE organization_id=$1 AND store_id=$2 AND quote_id=$3 AND version=$4`, s.Organization, s.Store, id, q.Version).
		Scan(&o.Total, &currency, &o.AdvancePercent, &o.ValidUntil, &agreedDue)
	if err != nil {
		return q, err
	}
	advance := Advance(o.Total, o.AdvancePercent)
	if agreedDue != nil {
		advance = *agreedDue
	}
	q.Total, q.Currency, q.Advance, q.ValidUntil = &o.Total, &currency, &advance, &o.ValidUntil
	err = tx.QueryRow(ctx, `SELECT id::text FROM tezroq.production_tasks WHERE organization_id=$1 AND store_id=$2 AND order_id=$3`, s.Organization, s.Store, q.OrderID).Scan(&q.Production)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return q, err
	}
	if q.Status == "quoted" && !o.ValidUntil.After(time.Now()) {
		q.Status = "expired"
	}
	return q, nil
}

// Convert runs when an order is confirmed, in the same transaction: an
// accepted quote becomes converted and opens its single production task.
// Scheduled orders without a quote also enter production on confirmation.
func Convert(ctx context.Context, tx pgx.Tx, org, shop, order string) error {
	_, err := tx.Exec(ctx, `WITH q AS (
 UPDATE tezroq.quotes q SET status='converted' FROM tezroq.orders o
 WHERE (o.organization_id,o.store_id,o.id)=(q.organization_id,q.store_id,q.order_id)
 AND q.organization_id=$1 AND q.store_id=$2 AND q.order_id=$3 AND q.status='accepted' AND o.status='confirmed'
 RETURNING q.organization_id,q.store_id,q.order_id), tasks AS (
 INSERT INTO tezroq.production_tasks(organization_id,store_id,order_id) SELECT * FROM q
 UNION ALL
 SELECT o.organization_id,o.store_id,o.id FROM tezroq.orders o
 JOIN tezroq.reservations r ON (r.organization_id,r.store_id,r.id)=(o.organization_id,o.store_id,o.reservation_id)
 WHERE o.organization_id=$1 AND o.store_id=$2 AND o.id=$3 AND o.status='confirmed'
 AND r.slot_id IS NOT NULL AND r.status='confirmed'
 AND NOT EXISTS (SELECT FROM tezroq.quotes q WHERE (q.organization_id,q.store_id,q.order_id)=(o.organization_id,o.store_id,o.id))
 ON CONFLICT DO NOTHING RETURNING organization_id,store_id,id,order_id,version,status,updated_at)
 INSERT INTO tezroq.production_task_history(organization_id,store_id,task_id,version,status,actor_id,reason,created_at)
 SELECT t.organization_id,t.store_id,t.id,t.version,t.status,
 (SELECT h.actor_id FROM tezroq.order_history h WHERE (h.organization_id,h.store_id,h.order_id)=(t.organization_id,t.store_id,t.order_id) AND h.status='confirmed' ORDER BY h.version DESC LIMIT 1),
 'order_confirmed',t.updated_at FROM tasks t`, org, shop, order)
	return err
}

// steps lists the production moves: queued → active → review → ready, and
// review → active with a reason.
var steps = map[string]string{"queued": "active", "active": "review", "review": "ready|active"}

// Production moves a production task one step. expected is the task version
// the operator saw.
func (s Service) Production(ctx context.Context, tx pgx.Tx, task string, expected int, to, reason string) error {
	if err := store.Scope(ctx, tx, s.Actor, s.Organization, s.Store); err != nil {
		return err
	}
	var order, orderStatus, from, branch string
	var version int
	err := tx.QueryRow(ctx, `SELECT order_id::text FROM tezroq.production_tasks WHERE organization_id=$1 AND store_id=$2 AND id=$3`, s.Organization, s.Store, task).Scan(&order)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	// Order first, then task: cancellation, refund and task motion use one lock order.
	err = tx.QueryRow(ctx, `SELECT status,branch_id::text FROM tezroq.orders WHERE organization_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE`, s.Organization, s.Store, order).Scan(&orderStatus, &branch)
	if err != nil {
		return err
	}
	err = tx.QueryRow(ctx, `SELECT status,version FROM tezroq.production_tasks WHERE organization_id=$1 AND store_id=$2 AND id=$3 FOR UPDATE`, s.Organization, s.Store, task).Scan(&from, &version)
	if err != nil {
		return err
	}
	m, err := access.Load(ctx, tx, s.Organization, s.Store, s.Actor)
	if err != nil {
		return err
	}
	if !m.Can(access.OrderUpdate, access.Target{BranchID: branch}) {
		return ErrDenied
	}
	if orderStatus != "confirmed" && orderStatus != "processing" {
		return ErrStale
	}
	reason = strings.TrimSpace(reason)
	if len(reason) > 500 {
		return ErrInvalid
	}
	if expected+1 == version && from == to {
		var replay bool
		err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.production_task_history WHERE organization_id=$1 AND store_id=$2 AND task_id=$3 AND version=$4 AND actor_id=$5 AND status=$6 AND coalesce(reason,'')=$7)`, s.Organization, s.Store, task, version, s.Actor, to, reason).Scan(&replay)
		if err != nil {
			return err
		}
		if replay {
			return nil
		}
	}
	allowed := false
	for _, next := range strings.Split(steps[from], "|") {
		allowed = allowed || next == to
	}
	if !allowed || (from == "review" && to == "active" && strings.TrimSpace(reason) == "") {
		return ErrInvalid
	}
	if version != expected {
		return ErrStale
	}
	_, err = tx.Exec(ctx, `WITH changed AS (
 UPDATE tezroq.production_tasks SET status=$4,version=version+1,reason=nullif($5,''),updated_at=clock_timestamp()
 WHERE organization_id=$1 AND store_id=$2 AND id=$3 RETURNING organization_id,store_id,id,version,status,reason,updated_at)
 INSERT INTO tezroq.production_task_history(organization_id,store_id,task_id,version,status,actor_id,reason,created_at)
 SELECT organization_id,store_id,id,version,status,$6,reason,updated_at FROM changed`, s.Organization, s.Store, task, to, reason, s.Actor)
	return err
}

// SellerAccept never creates a new order on behalf of a buyer. An already
// accepted version can still be read idempotently by an authorized seller.
func (s Service) SellerAccept(ctx context.Context, tx pgx.Tx, id string, version int) (string, error) {
	q, _, err := s.lock(ctx, tx, id, access.OrderCreate)
	if err != nil {
		return "", err
	}
	if q.Version != version {
		return "", ErrStale
	}
	if q.OrderID != nil {
		return *q.OrderID, nil
	}
	if q.Status != "quoted" {
		return "", ErrStale
	}
	if err = s.offers(ctx, tx); err != nil {
		return "", err
	}
	return "", ErrBuyerConsent
}
