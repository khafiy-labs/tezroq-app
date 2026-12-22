package customer

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// Buyer is a Telegram account in one organization.
type Buyer struct{ UserID, CustomerID string }

// FindBuyer returns pgx.ErrNoRows for an account without orders here. The
// Telegram ID must come from an active Mini App session.
func FindBuyer(ctx context.Context, tx pgx.Tx, org, telegram string) (Buyer, error) {
	var b Buyer
	err := tx.QueryRow(ctx, "SELECT user_id::text,customer_id::text FROM tezroq.buyers WHERE organization_id=$1 AND telegram_id=$2", org, telegram).
		Scan(&b.UserID, &b.CustomerID)
	return b, err
}

// EnsureBuyer creates the profile at the first order. Later orders keep it as
// it is. The caller serializes calls for one account.
func EnsureBuyer(ctx context.Context, tx pgx.Tx, org, telegram, contact string, p *Profile) (Buyer, error) {
	b, err := FindBuyer(ctx, tx, org, telegram)
	if !errors.Is(err, pgx.ErrNoRows) {
		return b, err
	}
	if b.CustomerID, err = Create(ctx, tx, org, "telegram", contact, "", p); err != nil {
		return b, err
	}
	if b.UserID, err = login.CreateBuyer(ctx, tx); err != nil {
		return b, err
	}
	_, err = tx.Exec(ctx, "INSERT INTO tezroq.buyers(organization_id,telegram_id,user_id,customer_id) VALUES($1,$2,$3,$4)", org, telegram, b.UserID, b.CustomerID)
	return b, err
}
