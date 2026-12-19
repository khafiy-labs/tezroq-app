package store

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

var ErrProductLimit = errors.New("product limit reached")

// ConsumeProduct charges one creation in the authorized store's transaction.
// Roll back the transaction on any error, including failure to insert the product.
func ConsumeProduct(ctx context.Context, tx pgx.Tx, org, storeID string) error {
	// Serialize with plan changes and other creators. A separate statement
	// gets a fresh READ COMMITTED snapshot after waiting for the store lock.
	var total, monthly *int64
	var zone string
	err := tx.QueryRow(ctx, `SELECT product_limit, monthly_product_limit, time_zone
 FROM tezroq.stores WHERE organization_id=$1 AND id=$2 FOR UPDATE`, org, storeID).Scan(&total, &monthly, &zone)
	if err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `WITH period AS (
 SELECT date_trunc('month', statement_timestamp() AT TIME ZONE $3)::date AS start_date
 ), usage_counts AS (
 SELECT coalesce(sum(products),0) AS lifetime,
 coalesce(sum(products) FILTER (WHERE month_start=period.start_date),0) AS current_month
 FROM tezroq.quota_usage CROSS JOIN period WHERE organization_id=$1 AND store_id=$2
 )
 INSERT INTO tezroq.quota_usage AS u (organization_id,store_id,month_start,products)
 SELECT $1,$2,start_date,1 FROM period CROSS JOIN usage_counts
 WHERE ($4::bigint IS NULL OR lifetime < $4) AND ($5::bigint IS NULL OR current_month < $5)
 ON CONFLICT (organization_id,store_id,month_start) DO UPDATE SET products=u.products+1`, org, storeID, zone, total, monthly)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrProductLimit
	}
	_, err = tx.Exec(ctx, `INSERT INTO tezroq.outbox (organization_id,store_id,kind) VALUES ($1,$2,'product.quota_consumed.v1')`, org, storeID)
	return err
}
