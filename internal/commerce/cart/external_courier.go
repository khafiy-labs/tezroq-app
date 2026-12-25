package cart

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

var (
	ErrExternalUnavailable = errors.New("external delivery unavailable")
	ErrExternalStale       = errors.New("external tariff expired or changed")
	ErrExternalBusy        = errors.New("external delivery result unresolved")
	ErrExternalAgreement   = errors.New("recipient has not accepted the new delivery fee")
)
var externalRef = regexp.MustCompile(`^[A-Za-z0-9_-]{1,100}$`)

// ExternalTariff is an injected synthetic quote, not an integration credential.
// There is no runtime gateway or HTTP route for the sandbox. Production cannot
// dispatch through this package. The agreement in the buyer order stays frozen.
type ExternalTariff struct {
	OrganizationID, StoreID, BranchID, Zone, Provider string
	FeeMinor                                          int64
	Payer                                             string
	CollectCash, Enabled                              bool
	ExpiresAt                                         time.Time
}
type ExternalOffer struct {
	ID, Provider, Payer                      string
	FeeMinor, BuyerAgreedMinor               int64
	BuyerTotalMinor, ProposedBuyerTotalMinor int64
	CollectCash, RequiresAgreement           bool
	ExpiresAt                                time.Time
}
type ExternalClaim = dbsql.GetExternalClaimRow

// ExternalSandbox simulates a seller-approved external claim. Its methods
// require a trusted tenant and order permission, not a browser's provider
// selection. No method sends a network request or changes custody or money.
type ExternalSandbox struct {
	Scope   Scope
	Tariffs []ExternalTariff
}
type externalOrder struct {
	branch, zone, status, currency, method string
	total, paid, delivery, version         int64
	isDelivery                             bool
}

func (s ExternalSandbox) lock(ctx context.Context, tx pgx.Tx, actor, order string) (externalOrder, access.Member, error) {
	var o externalOrder
	var m access.Member
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	if err := store.Scope(ctx, tx, actor, org, shop); err != nil {
		return o, m, err
	}
	var err error
	m, err = access.Load(ctx, tx, org, shop, actor)
	if err != nil {
		return o, m, err
	}
	q := dbsql.New(tx)
	locked, err := q.LockOrder(ctx, dbsql.LockOrderParams{OrganizationID: org, StoreID: shop, ID: order})
	if err != nil {
		return o, m, err
	}
	if !m.Can(access.OrderUpdate, access.Target{BranchID: locked.BranchID}) {
		return o, m, ErrForbidden
	}
	o.branch, o.status, o.method, o.total = locked.BranchID, locked.Status, locked.PaymentMethod, locked.Total
	facts, err := q.GetExternalOrderFacts(ctx, dbsql.GetExternalOrderFactsParams{OrganizationID: org, StoreID: shop, OrderID: order})
	if err != nil {
		return o, m, err
	}
	o.zone, o.currency, o.delivery, o.isDelivery, o.version = facts.Zone, facts.Currency, facts.DeliveryMinor, facts.Delivery, facts.Version
	o.paid, err = q.GetPaidTotal(ctx, order)
	return o, m, err
}
func (s ExternalSandbox) offers(o externalOrder, m access.Member, order string, now time.Time) []ExternalOffer {
	result := []ExternalOffer{}
	if o.status != "ready" || !o.isDelivery || o.zone == "" || o.version < 1 || o.currency != "UZS" {
		return result
	}
	for _, t := range s.Tariffs {
		if !t.Enabled || t.OrganizationID != s.Scope.OrganizationID || t.StoreID != s.Scope.StoreID || t.BranchID != o.branch || t.Zone != o.zone ||
			(t.Provider != "yandex" && t.Provider != "regional") || t.FeeMinor < 0 || !now.Before(t.ExpiresAt) || (t.Payer != "seller" && t.Payer != "recipient") {
			continue
		}
		cod := o.method == "cash" && o.paid < o.total
		if cod && (!t.CollectCash || !m.Can(access.FinanceRecord, access.Target{BranchID: o.branch})) {
			continue
		}
		// A new recipient charge cannot change a frozen buyer agreement. The new
		// amount is visible to the seller, but cannot be accepted without a new
		// buyer agreement (not implemented in this sandbox).
		proposed := o.total
		if t.Payer == "recipient" {
			goods := o.total - o.delivery
			if goods < 0 || t.FeeMinor > math.MaxInt64-goods {
				continue
			}
			proposed = goods + t.FeeMinor
		}
		offer := ExternalOffer{Provider: t.Provider, Payer: t.Payer, FeeMinor: t.FeeMinor, BuyerAgreedMinor: o.delivery,
			BuyerTotalMinor: o.total, ProposedBuyerTotalMinor: proposed, CollectCash: cod,
			RequiresAgreement: proposed != o.total, ExpiresAt: t.ExpiresAt.UTC()}
		raw, _ := json.Marshal([]any{s.Scope.OrganizationID, s.Scope.StoreID, o.branch, order, o.version, offer})
		sum := sha256.Sum256(raw)
		offer.ID = hex.EncodeToString(sum[:])
		result = append(result, offer)
	}
	return result
}
func (s ExternalSandbox) Offers(ctx context.Context, tx pgx.Tx, actor, order string) ([]ExternalOffer, error) {
	o, m, err := s.lock(ctx, tx, actor, order)
	if err != nil {
		return nil, err
	}
	active, err := activeExternalCourier(ctx, tx, s.Scope.OrganizationID, s.Scope.StoreID, order)
	if err != nil {
		return nil, err
	}
	if active {
		return []ExternalOffer{}, nil
	}
	internal, err := getCourierTask(ctx, tx, s.Scope.OrganizationID, s.Scope.StoreID, order)
	if err != nil {
		return nil, err
	}
	if internal != nil && internal.Status != "cancelled" {
		return []ExternalOffer{}, nil
	}
	now, err := dbsql.New(tx).ExternalNow(ctx)
	if err != nil {
		return nil, err
	}
	return s.offers(o, m, order, now), nil
}
func activeExternalCourier(ctx context.Context, tx pgx.Tx, org, shop, order string) (bool, error) {
	return dbsql.New(tx).ActiveExternalCourier(ctx, dbsql.ActiveExternalCourierParams{OrganizationID: org, StoreID: shop, OrderID: order})
}

// Reserve persists the exclusive claim before a mock may simulate sending.
// The returned boolean is true only for the single new claim; callers must
// commit the transaction before simulating any send. A replay never
// sends again, even after quote expiry or provider disablement.
func (s ExternalSandbox) Reserve(ctx context.Context, tx pgx.Tx, actor, order, key, quoteID string) (ExternalClaim, bool, error) {
	var empty ExternalClaim
	if !returnKey(key) || len(quoteID) != 64 {
		return empty, false, ErrExternalUnavailable
	}
	o, m, err := s.lock(ctx, tx, actor, order)
	if err != nil {
		return empty, false, err
	}
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	q := dbsql.New(tx)
	prior, err := q.GetExternalReplay(ctx, dbsql.GetExternalReplayParams{OrganizationID: org, StoreID: shop, ActorID: actor, RequestKey: key})
	if err == nil {
		if prior.OrderID != order || prior.QuoteID != quoteID {
			return empty, false, ErrConflict
		}
		return ExternalClaim(prior), false, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return empty, false, err
	}
	active, err := activeExternalCourier(ctx, tx, org, shop, order)
	if err != nil {
		return empty, false, err
	}
	if active {
		return empty, false, ErrExternalBusy
	}
	internal, err := getCourierTask(ctx, tx, org, shop, order)
	if err != nil {
		return empty, false, err
	}
	if internal != nil && internal.Status != "cancelled" {
		return empty, false, ErrExternalBusy
	}
	now, err := dbsql.New(tx).ExternalNow(ctx)
	if err != nil {
		return empty, false, err
	}
	var quote *ExternalOffer
	for _, off := range s.offers(o, m, order, now) {
		if off.ID == quoteID {
			v := off
			quote = &v
			break
		}
	}
	if quote == nil {
		return empty, false, ErrExternalStale
	}
	if quote.RequiresAgreement {
		return empty, false, ErrExternalAgreement
	}
	if err = tenant.Actor(ctx, tx, actor); err != nil {
		return empty, false, err
	}
	claim, err := q.InsertExternalClaim(ctx, dbsql.InsertExternalClaimParams{OrganizationID: org, StoreID: shop, OrderID: order, ActorID: actor, RequestKey: key, QuoteID: quote.ID, Provider: quote.Provider, BranchID: o.branch, QuoteMinor: quote.FeeMinor, Payer: quote.Payer, CollectCash: quote.CollectCash, ExpiresAt: quote.ExpiresAt})
	if errors.Is(err, pgx.ErrNoRows) {
		current, e := q.ExternalNow(ctx)
		if e != nil {
			return empty, false, e
		}
		if !current.Before(quote.ExpiresAt) {
			return empty, false, ErrExternalStale
		}
		return empty, false, ErrExternalBusy
	}
	return ExternalClaim(claim), err == nil, err
}

// Observe applies exact, authenticated synthetic provider evidence. No callback
// route accepts it. A timeout alone never releases risk; only confirmed absence
// or cancellation of the original claim can allow a new provider.
func (s ExternalSandbox) Observe(ctx context.Context, tx pgx.Tx, actor, order, id, provider, state, reference string) (ExternalClaim, error) {
	var empty ExternalClaim
	_, _, err := s.lock(ctx, tx, actor, order)
	if err != nil {
		return empty, err
	}
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	q := dbsql.New(tx)
	c, err := q.GetExternalClaim(ctx, dbsql.GetExternalClaimParams{OrganizationID: org, StoreID: shop, OrderID: order, ID: id})
	if err != nil {
		return empty, err
	}
	if c.Provider != provider {
		return empty, ErrExternalUnavailable
	}
	if state == c.Status && reference == c.RemoteRef {
		return c, nil
	}
	switch {
	case c.Status == "uncertain" && state == "not_booked" && reference == "":
	case c.Status == "uncertain" && state == "booked" && externalRef.MatchString(reference):
	case c.Status == "booked" && state == "cancelled" && reference == c.RemoteRef && externalRef.MatchString(reference):
	default:
		return empty, ErrExternalBusy
	}
	if err = tenant.Actor(ctx, tx, actor); err != nil {
		return empty, err
	}
	result, err := q.UpdateExternalClaim(ctx, dbsql.UpdateExternalClaimParams{Status: state, RemoteRef: reference, OrganizationID: org, StoreID: shop, OrderID: order, ID: id})
	return ExternalClaim(result), err
}
