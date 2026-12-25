package plan

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
)

// Reconcile adds the notices that are due, deletes old contacts and returns the
// count of records that no source explains. It changes no plan: each request
// reads the end of a plan from the clock of the database. A pass after a stop of
// the worker finds the same state, so it needs no list of missed passes.
func Reconcile(ctx context.Context, pool *pgxpool.Pool) (int64, error) {
	q := dbsql.New(pool)
	_, failed := q.ExpirePlanContacts(ctx)
	stores, err := q.ListPlanNoticeStores(ctx)
	failed = errors.Join(failed, err)
	for _, s := range stores {
		// Each store has its own transaction, so one failure does not stop the others.
		if _, err := q.NotePlanState(ctx, dbsql.NotePlanStateParams(s)); err != nil {
			if ctx.Err() != nil {
				return 0, ctx.Err()
			}
			failed = errors.Join(failed, err)
		}
	}
	health, err := q.GetPlanHealth(ctx)
	return health.Drift, errors.Join(failed, err)
}
