package database

import (
	"context"
	"embed"
	"errors"
	"io/fs"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivermigrate"
)

//go:embed migrations/*.sql
var migrations embed.FS

func Migrate(ctx context.Context, pool *pgxpool.Pool) error {
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		return err
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, db, files)
	if err != nil {
		return err
	}
	if _, err = provider.Up(ctx); err != nil {
		return err
	}
	m, err := rivermigrate.New(riverpgxv5.New(pool), &rivermigrate.Config{Schema: "jobs"})
	if err != nil {
		return err
	}
	_, err = m.Migrate(ctx, rivermigrate.DirectionUp, nil)
	return err
}

// Role budgets total 74 of the local server's 100 slots, leaving 26 for
// reserved connections and operations. Keep these in sync with compose.yaml.
const (
	API      = "tezroq_api"
	Worker   = "tezroq_worker"
	Migrator = "tezroq_migrate"
)

func poolLimit(role, replicas string) (int32, error) {
	var slots int
	switch role {
	case API:
		slots = 48
	case Worker:
		slots = 24
	case Migrator:
		slots = 2
	default:
		return 0, errors.New("unknown database role")
	}
	n, err := strconv.Atoi(replicas)
	if err != nil || n < 1 || n > slots {
		return 0, errors.New("invalid replica count for database budget")
	}
	return int32(slots / n), nil
}

func Open(ctx context.Context, url, role, replicas string, timeout time.Duration) (*pgxpool.Pool, error) {
	if timeout < time.Millisecond {
		return nil, errors.New("query timeout below one millisecond")
	}
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, err
	}
	if cfg.ConnConfig.User != role {
		return nil, errors.New("unexpected database user")
	}
	cfg.MaxConns, err = poolLimit(role, replicas)
	if err != nil {
		return nil, err
	}
	if cfg.MinConns > cfg.MaxConns || cfg.MinIdleConns > cfg.MaxConns {
		return nil, errors.New("pool minimum exceeds budget")
	}
	cfg.ConnConfig.RuntimeParams["statement_timeout"] = strconv.FormatInt(timeout.Milliseconds(), 10)
	if role == Migrator {
		cfg.ConnConfig.RuntimeParams["lock_timeout"] = "3s"
	}
	return pgxpool.NewWithConfig(ctx, cfg)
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
		var pgErr *pgconn.PgError
		if attempt == maxAttempts || !errors.As(err, &pgErr) || (pgErr.Code != "40001" && pgErr.Code != "40P01") {
			return err
		}
	}
}
