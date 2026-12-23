// Package operator serves platform admins, who work across all stores.
package operator

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// RefreshStats copies the recent business days of every store to store_days.
// Each day is a separate statement, so one large store cannot exceed the query
// timeout for the others. A failed pass starts again from the same days.
func RefreshStats(ctx context.Context, pool *pgxpool.Pool) error {
	var started time.Time
	if err := pool.QueryRow(ctx, "SELECT now()").Scan(&started); err != nil {
		return err
	}
	rows, err := pool.Query(ctx, "SELECT org::text,shop::text,days FROM tezroq.stats_stores()")
	if err != nil {
		return err
	}
	type target struct {
		Org, Shop string
		Days      int
	}
	stores, err := pgx.CollectRows(rows, pgx.RowToStructByPos[target])
	if err != nil {
		return err
	}
	for _, s := range stores {
		for back := range s.Days {
			if _, err := pool.Exec(ctx, "SELECT tezroq.refresh_store_day($1,$2,$3)", s.Org, s.Shop, back); err != nil {
				return err
			}
		}
	}
	_, err = pool.Exec(ctx, "UPDATE jobs.monitor SET stats=$1", started)
	return err
}
