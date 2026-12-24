package database

import (
	"context"
	"embed"
	"errors"
	"io/fs"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/pressly/goose/v3"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"github.com/riverqueue/river/rivermigrate"
)

//go:generate go run github.com/sqlc-dev/sqlc/cmd/sqlc@v1.30.0 generate -f ../sqlc.yaml

//go:embed migrations/*.sql
var migrations embed.FS

// Derive the required version from the same files the migrator applies.
var requiredSchemaVersion = func() int64 {
	files, err := migrations.ReadDir("migrations")
	if err != nil {
		panic(err)
	}
	var latest int64
	for _, file := range files {
		version, _, ok := strings.Cut(file.Name(), "_")
		n, err := strconv.ParseInt(version, 10, 64)
		if file.IsDir() || !ok || err != nil || n <= 0 {
			panic("invalid embedded database migration")
		}
		latest = max(latest, n)
	}
	if latest == 0 {
		panic("no embedded database migrations")
	}
	return latest
}()

// RequiredSchemaVersion is the newest migration embedded in this binary.
func RequiredSchemaVersion() int64 { return requiredSchemaVersion }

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
	cfg.ConnConfig.RuntimeParams["idle_in_transaction_session_timeout"] = "30s"
	cfg.ConnConfig.RuntimeParams["statement_timeout"] = strconv.FormatInt(timeout.Milliseconds(), 10)
	if role == Migrator {
		cfg.ConnConfig.RuntimeParams["lock_timeout"] = "3s"
	}
	return pgxpool.NewWithConfig(ctx, cfg)
}

func WithinTx(ctx context.Context, p *pgxpool.Pool, fn func(pgx.Tx) error) error {
	return transaction.WithinTx(ctx, p, fn)
}
func WithinRetryableTx(ctx context.Context, p *pgxpool.Pool, fn func(pgx.Tx) error) error {
	return transaction.WithinRetryableTx(ctx, p, fn)
}
