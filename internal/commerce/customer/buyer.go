package customer

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// Buyer is a Telegram account in one store.
type Buyer struct{ UserID, CustomerID string }

// unnamed is the profile name of a buyer who saved no name and has none in Telegram.
const unnamed = "Telegram"

// FindBuyer returns pgx.ErrNoRows for an account without orders in the store.
// The Telegram ID must come from an active Mini App session.
func FindBuyer(ctx context.Context, tx pgx.Tx, org, shop, telegram string) (Buyer, error) {
	var b Buyer
	err := tx.QueryRow(ctx, "SELECT user_id::text,customer_id::text FROM tezroq.buyers WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3", org, shop, telegram).
		Scan(&b.UserID, &b.CustomerID)
	return b, err
}

// EnsureBuyer creates the profile at the first order in the store. It holds no
// contact until Save. The caller serializes calls for one account.
func EnsureBuyer(ctx context.Context, tx pgx.Tx, org, shop string, session login.Buyer) (Buyer, error) {
	b, err := FindBuyer(ctx, tx, org, shop, session.Telegram)
	if err == nil {
		_, err = tx.Exec(ctx, "UPDATE tezroq.buyers SET username=$4 WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3 AND username<>$4", org, shop, session.Telegram, session.Username)
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return b, err
	}
	name := session.Name
	if name == "" {
		name = unnamed
	}
	if err = tx.QueryRow(ctx, "INSERT INTO tezroq.customers(organization_id,display_name,source) VALUES($1,$2,'telegram') RETURNING id::text", org, name).Scan(&b.CustomerID); err != nil {
		return b, err
	}
	if b.UserID, err = login.CreateBuyer(ctx, tx); err != nil {
		return b, err
	}
	_, err = tx.Exec(ctx, "INSERT INTO tezroq.buyers(organization_id,store_id,telegram_id,user_id,customer_id,username) VALUES($1,$2,$3,$4,$5,$6)", org, shop, session.Telegram, b.UserID, b.CustomerID, session.Username)
	return b, err
}
