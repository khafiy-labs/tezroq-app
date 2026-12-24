package store

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// Brand is the public identity of a store.
type Brand struct {
	Name, Description string
	// Logo is the media ID of an uploaded logo.
	Logo string
	// Linked means that the logo is an outside address. The API never loads it.
	Linked bool
}

// ReadBrand reads the store of the current tenant context.
func ReadBrand(ctx context.Context, tx pgx.Tx, org, shop string) (Brand, error) {
	s, err := read(ctx, tx, org, shop)
	if err != nil {
		return Brand{}, err
	}
	b := Brand{Name: s.Name}
	_, data, _, err := snapshot(ctx, tx, &login.Seller{OrganizationID: org, StoreID: shop})
	if err != nil {
		return b, err
	}
	if v := data.Storefront; v != nil {
		b.Description, b.Logo = v.Description, v.LogoMedia
		b.Linked = v.LogoMedia == "" && v.Logo != ""
	}
	return b, nil
}
