package store

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// Shop is a store found by its public slug, with the settings a buyer needs.
type Shop struct {
	OrganizationID, StoreID, Name, Currency string
	// Settings is the current settings version.
	Settings                        int64
	Open, RequireName, RequirePhone bool
	// Warehouse is where buyer orders reserve stock.
	Warehouse string
}

// OpenShop finds a public store and sets its tenant context for the rest of tx.
// The slug gives no access: callers must limit what they read and write.
// It returns pgx.ErrNoRows for an unknown slug.
func OpenShop(ctx context.Context, tx pgx.Tx, slug string) (Shop, error) {
	var s Shop
	if _, err := tx.Exec(ctx, "SELECT set_config('app.shop_slug',$1,true)", slug); err != nil {
		return s, err
	}
	if err := tx.QueryRow(ctx, "SELECT organization_id::text,id::text,name,currency FROM tezroq.stores WHERE slug=$1", slug).
		Scan(&s.OrganizationID, &s.StoreID, &s.Name, &s.Currency); err != nil {
		return s, err
	}
	if _, err := tx.Exec(ctx, "SELECT set_config('app.organization_id',$1,true),set_config('app.store_id',$2,true)", s.OrganizationID, s.StoreID); err != nil {
		return s, err
	}
	version, data, _, err := snapshot(ctx, tx, &login.Seller{OrganizationID: s.OrganizationID, StoreID: s.StoreID})
	if err != nil {
		return s, err
	}
	s.Settings = version
	// A store without storefront settings is open and asks for both contacts.
	s.Open, s.RequireName, s.RequirePhone = true, true, true
	if v := data.Storefront; v != nil {
		s.Open, s.RequireName, s.RequirePhone = v.Open, v.Name, v.Phone
	}
	effective, err := data.resolve()
	if err != nil {
		return s, err
	}
	if *effective.Stock {
		s.Warehouse = *effective.Warehouse
		return s, nil
	}
	err = tx.QueryRow(ctx, "SELECT id::text FROM tezroq.warehouses WHERE organization_id=$1 AND store_id=$2 AND is_default", s.OrganizationID, s.StoreID).Scan(&s.Warehouse)
	return s, err
}
