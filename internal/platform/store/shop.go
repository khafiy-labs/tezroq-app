package store

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// Shop is a store found by its public slug, with the settings a buyer needs.
type Shop struct {
	OrganizationID, StoreID, Name, Currency string
	// Settings is the current settings version.
	Settings                        int64
	Open, RequireName, RequirePhone bool
	// State is the sales state. Open means that the store is live.
	State string
	Sales Sales
	// Suspended means that the platform stopped the store. It is then also closed.
	Suspended bool
	// Warehouse is where buyer orders reserve stock.
	Warehouse string
	// TracksStock and MadeToOrder describe the effective configuration, never a buyer choice.
	TracksStock, MadeToOrder bool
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
// The slug gives no access: callers must limit what they read and write, and
// bot.CheckDraft decides who reads a draft store.
// It returns pgx.ErrNoRows for an unknown slug.
func OpenShop(ctx context.Context, tx pgx.Tx, slug string) (Shop, error) {
	var s Shop
	q := dbsql.New(tx)
	if err := q.SetShopSlug(ctx, slug); err != nil {
		return s, err
	}
	row, err := q.FindShop(ctx, slug)
	if err != nil {
		return s, err
	}
	s.OrganizationID, s.StoreID, s.Name, s.Currency = row.OrganizationID, row.StoreID, row.Name, row.Currency
	if err := tenant.Scope(ctx, tx, s.OrganizationID, s.StoreID); err != nil {
		return s, err
	}
	version, data, _, err := snapshot(ctx, tx, &login.Seller{OrganizationID: s.OrganizationID, StoreID: s.StoreID})
	if err != nil {
		return s, err
	}
	s.Settings = version
	sales, err := LoadSales(ctx, tx, s.OrganizationID, s.StoreID)
	if err != nil {
		return s, err
	}
	s.State, s.Sales = sales.State, sales
	// A store without storefront settings asks for both contacts.
	s.RequireName, s.RequirePhone, s.Layout = true, true, "grid"
	if v := data.Storefront; v != nil {
		s.RequireName, s.RequirePhone = v.Name, v.Phone
		s.Color, s.Description, s.Comment, s.look = v.Color, v.Description, v.Comment, *v
		s.Layout = v.layout()
	}
	s.Suspended = row.Suspended
	s.Open = sales.Orders() && !row.Suspended
	effective, err := data.resolve()
	if err != nil {
		return s, err
	}
	s.TracksStock, s.MadeToOrder = *effective.Stock, *effective.Made
	if *effective.Stock {
		s.Warehouse = *effective.Warehouse
		return s, nil
	}
	s.Warehouse, err = q.GetDefaultWarehouse(ctx, dbsql.GetDefaultWarehouseParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID})
	return s, err
}
