package database

import (
	"errors"
	"fmt"
	"io/fs"
	urlpkg "net/url"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/pressly/goose/v3"
)

func TestPostgres(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set TEST_DATABASE_URL for a disposable PostgreSQL cluster")
	}
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot connect to test cluster")
	}
	defer admin.Close(ctx)
	for _, path := range []string{"empty", "previous"} {
		t.Run(path, func(t *testing.T) {
			name := fmt.Sprintf("kha24_%d", time.Now().UnixNano())
			if _, err := admin.Exec(ctx, "CREATE DATABASE "+name); err != nil {
				t.Fatal(err)
			}
			defer func() {
				if _, err := admin.Exec(ctx, "DROP DATABASE "+name); err != nil {
					t.Error(err)
				}
			}()
			u, err := urlpkg.Parse(url)
			if err != nil {
				t.Fatal("invalid test URL")
			}
			u.Path = "/" + name
			pool, err := Open(ctx, u.String(), 2*time.Second)
			if err != nil {
				t.Fatal(err)
			}
			defer pool.Close()
			if pool.Config().ConnConfig.Database != name {
				t.Fatal("unexpected database")
			}
			if path == "previous" {
				db := stdlib.OpenDBFromPool(pool)
				defer db.Close()
				files, err := fs.Sub(migrations, "migrations")
				if err != nil {
					t.Fatal(err)
				}
				p, err := goose.NewProvider(goose.DialectPostgres, db, files)
				if err != nil {
					t.Fatal(err)
				}
				if _, err = p.UpTo(ctx, 1); err != nil {
					t.Fatal(err)
				}
			}
			if err := Migrate(ctx, pool); err != nil {
				t.Fatal(err)
			}
			if ok, err := dbsql.New(pool).IsPrimary(ctx); err != nil || !ok {
				t.Fatalf("primary=%v err=%v", ok, err)
			}
			if _, err := pool.Exec(ctx, "CREATE TABLE probe(id int primary key)"); err != nil {
				t.Fatal(err)
			}
			failure := errors.New("injected")
			for i := 0; i < 2; i++ {
				err := WithinTx(ctx, pool, func(tx pgx.Tx) error {
					if _, err := tx.Exec(ctx, "INSERT INTO probe VALUES (1)"); err != nil {
						return err
					}
					if i == 0 {
						return failure
					}
					return nil
				})
				if i == 0 && !errors.Is(err, failure) || i == 1 && err != nil {
					t.Fatal("unexpected transaction result", err)
				}
				var count int
				if err := pool.QueryRow(ctx, "SELECT count(*) FROM probe").Scan(&count); err != nil || count != i {
					t.Fatalf("rows=%d err=%v", count, err)
				}
			}
			_, err = pool.Exec(ctx, "SELECT pg_sleep(10)")
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != "57014" {
				t.Fatalf("expected statement timeout, got %v", err)
			}
			if err := pool.Ping(ctx); err != nil {
				t.Fatal(err)
			}
			pool.Close()
			if err := pool.Ping(ctx); err == nil {
				t.Fatal("closed pool accepted query")
			}
		})
	}
}
