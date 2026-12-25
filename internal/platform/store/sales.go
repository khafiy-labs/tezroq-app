package store

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// States of a store for new business. Orders that exist continue in each one.
const (
	Draft         = "draft"
	InquiriesOnly = "inquiries_only"
	Live          = "live"
	Paused        = "paused"
)

// ErrClosed means that the state of the store refuses this new business.
var ErrClosed = errors.New("the store takes no new business of this kind")

// Sales is what a store takes now by the decision of its owner. A service can
// still be broken, and its own check refuses the work then.
type Sales struct{ dbsql.GetSalesStateRow }

// Quote reports whether the price is agreed before the order.
func (s Sales) Quote() bool { return s.Path == "quote" }

// Orders reports whether a new order can be placed.
func (s Sales) Orders() bool { return s.State == Live }

// Offers reports whether a price offer can be sent and accepted.
func (s Sales) Offers() bool { return s.State == Live && s.Quote() }

// Inquiries reports whether a buyer can start a conversation. A live store
// without the consultation takes only orders.
func (s Sales) Inquiries() bool {
	return s.State == InquiriesOnly || s.State == Live && (s.Consultation || s.Quote())
}

func salesKey(org, shop string) string { return org + "/" + shop + "/sales-state" }

// LoadSales reads the state under the active tenant context.
func LoadSales(ctx context.Context, tx pgx.Tx, org, shop string) (Sales, error) {
	row, err := dbsql.New(tx).GetSalesState(ctx, dbsql.GetSalesStateParams{OrganizationID: org, StoreID: shop})
	return Sales{row}, err
}

// HoldSales reads the state and keeps it until the end of tx, so a store does
// not close between the check and the new order.
func HoldSales(ctx context.Context, tx pgx.Tx, org, shop string) (Sales, error) {
	if err := dbsql.New(tx).ShareKey(ctx, salesKey(org, shop)); err != nil {
		return Sales{}, err
	}
	return LoadSales(ctx, tx, org, shop)
}

// LockSales waits for the new business in progress and reads the state for a
// change of it.
func LockSales(ctx context.Context, tx pgx.Tx, org, shop string) (Sales, error) {
	if err := dbsql.New(tx).LockKey(ctx, salesKey(org, shop)); err != nil {
		return Sales{}, err
	}
	return LoadSales(ctx, tx, org, shop)
}

// SetPath follows a sales policy with another path. The state stays the same.
// The caller holds LockSales, which returned now before the change.
func SetPath(ctx context.Context, tx pgx.Tx, org, shop, user string, quote bool, now Sales) error {
	if quote == now.Quote() {
		return nil
	}
	now.Path = "direct"
	if quote {
		now.Path = "quote"
	}
	saved, err := SetState(ctx, tx, org, shop, user, now.State, now)
	if err == nil && !saved {
		err = errStaleConfig
	}
	return err
}

// SetState saves the next version of the state. It returns false when another
// change was first. The caller holds LockSales and has checked the store.
//
// It repeats the state in storefront.open of the settings. An older API knows
// only this flag and sells directly in an open store, so a store that sells by
// a quote is closed there.
func SetState(ctx context.Context, tx pgx.Tx, org, shop, user, state string, now Sales) (bool, error) {
	added, err := dbsql.New(tx).AddSalesState(ctx, dbsql.AddSalesStateParams{OrganizationID: org, StoreID: shop, Version: now.Version + 1, State: state, ActorID: user})
	if err != nil || added != 1 {
		return false, err
	}
	if open := state == Live && !now.Quote(); open != now.Open {
		err = setOpen(ctx, tx, org, shop, user, open)
	}
	return err == nil, err
}

func setOpen(ctx context.Context, tx pgx.Tx, org, shop, user string, open bool) error {
	version, data, _, err := snapshot(ctx, tx, &login.Seller{OrganizationID: org, StoreID: shop})
	if err != nil {
		return err
	}
	data.setOpen(open)
	raw, err := json.Marshal(data)
	if err != nil {
		return err
	}
	added, err := dbsql.New(tx).AddSettingsVersion(ctx, dbsql.AddSettingsVersionParams{OrganizationID: org, StoreID: shop, Version: version + 1, Layers: raw, ActorID: user})
	if err == nil && added != 1 {
		err = errStaleConfig
	}
	return err
}

// setOpen keeps the other values. Settings without a storefront are open.
func (l *layers) setOpen(open bool) {
	switch {
	case l.Storefront != nil:
		l.Storefront.Open = open
	case !open:
		l.Storefront = &storefront{Color: "#b83a14", Name: true, Phone: true}
	}
}

// SaveDeliveryConfiguration updates the store-owned delivery rate. The caller has
// validated the amount, permission and revision under the sales lock.
func SaveDeliveryConfiguration(ctx context.Context, tx pgx.Tx, org, shop string, rates []byte) (int64, error) {
	return dbsql.New(tx).SetDeliveryRate(ctx, dbsql.SetDeliveryRateParams{OrganizationID: org, StoreID: shop, Rates: rates})
}
