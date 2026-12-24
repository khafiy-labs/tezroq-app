package store

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
)

var ErrProductLimit = errors.New("product limit reached")

// ConsumeProduct charges one creation in the authorized store's transaction.
// Roll back the transaction on any error, including failure to insert the product.
func ConsumeProduct(ctx context.Context, tx pgx.Tx, org, storeID string) error {
	// Serialize with plan changes and other creators. A separate statement
	// gets a fresh READ COMMITTED snapshot after waiting for the store lock.
	q := dbsql.New(tx)
	plan, err := q.LockStoreQuota(ctx, dbsql.LockStoreQuotaParams{OrganizationID: org, ID: storeID})
	if err != nil {
		return err
	}
	charged, err := q.ConsumeProductQuota(ctx, dbsql.ConsumeProductQuotaParams{TimeZone: plan.TimeZone, OrganizationID: org, StoreID: storeID,
		ProductLimit: plan.ProductLimit, MonthlyLimit: plan.MonthlyProductLimit})
	if err != nil {
		return err
	}
	if charged == 0 {
		return ErrProductLimit
	}
	return outbox.Publish(ctx, tx, org, storeID, "product.quota_consumed.v1", "")
}
