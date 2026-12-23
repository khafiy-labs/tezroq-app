package store

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// Shop is a store found by its public slug, with the settings a buyer needs.
type Shop struct {
	OrganizationID, StoreID, Name, Currency string
	// Settings is the current settings version.
	Settings                        int64
	Open, RequireName, RequirePhone bool
	// Warehouse is where buyer orders reserve stock.
	Warehouse string
	// Color is empty until the seller saves the storefront settings.
	Color, Description, Layout string
	Comment                    bool
	look                       storefront
}

// LogoURL signs the logo. Call it after the transaction.
func (s Shop) LogoURL(ctx context.Context, media Objects) string {
	return s.look.logoURL(ctx, media, s.OrganizationID, s.StoreID)
}

// OpenShop finds a public store and sets its tenant context for the rest of tx.
// The slug gives no access: callers must limit what they read and write.
// It returns pgx.ErrNoRows for an unknown slug.
func OpenShop(ctx context.Context, tx pgx.Tx, slug string) (Shop, error) {
	var s Shop
	if _, err := tx.Exec(ctx, "SELECT set_config('app.shop_slug',$1,true)", slug); err != nil {
		return s, err
	}
	var suspended bool
	if err := tx.QueryRow(ctx, "SELECT organization_id::text,id::text,name,currency,suspended_at IS NOT NULL FROM tezroq.stores WHERE slug=$1", slug).
		Scan(&s.OrganizationID, &s.StoreID, &s.Name, &s.Currency, &suspended); err != nil {
		return s, err
	}
	if err := tenant.Scope(ctx, tx, s.OrganizationID, s.StoreID); err != nil {
		return s, err
	}
	version, data, _, err := snapshot(ctx, tx, &login.Seller{OrganizationID: s.OrganizationID, StoreID: s.StoreID})
	if err != nil {
		return s, err
	}
	s.Settings = version
	// A store without storefront settings is open and asks for both contacts.
	s.Open, s.RequireName, s.RequirePhone, s.Layout = true, true, true, "grid"
	if v := data.Storefront; v != nil {
		s.Open, s.RequireName, s.RequirePhone = v.Open, v.Name, v.Phone
		s.Color, s.Description, s.Comment, s.look = v.Color, v.Description, v.Comment, *v
		s.Layout = v.layout()
	}
	s.Open = s.Open && !suspended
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
