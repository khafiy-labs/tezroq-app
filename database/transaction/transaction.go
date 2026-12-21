package transaction

import (
	"context"
	"errors"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"time"
)

func Retryable(err error) bool {
	var e *pgconn.PgError
	return errors.As(err, &e) && (e.Code == "40001" || e.Code == "40P01")
}

// Keep external HTTP calls outside fn. Dispatch side effects after successful commit.
// WithinTx owns the transaction. Callers must leave commit and rollback to it.
func WithinTx(ctx context.Context, pool *pgxpool.Pool, fn func(pgx.Tx) error) (err error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if rollback := tx.Rollback(cleanup); rollback != nil && !errors.Is(rollback, pgx.ErrTxClosed) {
			err = errors.Join(err, rollback)
		}
	}()
	if err = fn(tx); err != nil {
		return err
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// WithinRetryableTx runs fn in up to three fresh transactions on serialization
// failure or deadlock. Only opt in if all reads and writes can be replayed.
// As with WithinTx, leave transaction control to the helper and defer external
// effects until it returns successfully.
func WithinRetryableTx(ctx context.Context, pool *pgxpool.Pool, fn func(pgx.Tx) error) error {
	const maxAttempts = 3
	for attempt := 1; ; attempt++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		err := WithinTx(ctx, pool, fn)

		if attempt == maxAttempts || !Retryable(err) {
			return err
		}
	}
}
