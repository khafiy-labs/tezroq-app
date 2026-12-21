package database

import (
	"errors"
	"fmt"
	"io/fs"
	urlpkg "net/url"
	"os"
	"testing"
	"time"

	"crypto/sha256"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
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
			if _, err := admin.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate"); err != nil {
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
			u.User = urlpkg.User(Migrator)
			pool, err := Open(ctx, u.String(), Migrator, "1", 2*time.Second)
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
				if _, err = p.UpTo(ctx, 40); err != nil {
					t.Fatal(err)
				}
				if _, err := pool.Exec(ctx, "INSERT INTO tezroq.users(email) VALUES ('Case@example.org'),('case@example.org')"); err != nil {
					t.Fatal(err)
				}
			}
			if err := Migrate(ctx, pool); err != nil {
				t.Fatal(err)
			}
			if path == "previous" {
				var n int
				if err := pool.QueryRow(ctx, "SELECT count(*) FROM tezroq.users WHERE lower(email)='case@example.org'").Scan(&n); err != nil || n != 1 {
					t.Fatalf("identity merge %d %v", n, err)
				}
			}
			for _, role := range []string{API, Worker} {
				u.User = urlpkg.User(role)
				runtime, err := Open(ctx, u.String(), role, "3", 2*time.Second)
				if err != nil {
					t.Fatal(err)
				}
				defer runtime.Close()
				if path == "previous" && role == API {
					checkLogin(t, runtime)
					var linked bool
					if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.sessions s JOIN tezroq.users u ON u.email=s.external_id WHERE u.email='case@example.org')`).Scan(&linked); err != nil || !linked {
						t.Fatal("mixed-case login lost existing identity")
					}
					h := sha256.Sum256([]byte("quota"))
					if _, err := pool.Exec(ctx, `INSERT INTO tezroq.sessions(digest,provider,external_id,uploads) VALUES ($1,'email','case@example.org',99)`, h[:]); err != nil {
						t.Fatal(err)
					}
					err = pgx.BeginFunc(ctx, runtime, func(tx pgx.Tx) error {
						for _, want := range []bool{true, false} {
							ok, err := login.ReserveMedia(ctx, tx, "quota")
							if err != nil {
								return err
							}
							if ok != want {
								return errors.New("media quota")
							}
						}
						return nil
					})
					if err != nil {
						t.Fatal(err)
					}
				}
				var safe bool
				err = runtime.QueryRow(ctx, `SELECT NOT rolsuper AND NOT rolbypassrls
 AND NOT pg_has_role(current_user,'tezroq_migrate','MEMBER')
 AND rolconnlimit=$1 AND NOT has_schema_privilege('tezroq','CREATE')
 FROM pg_roles WHERE rolname=current_user`, runtime.Config().MaxConns*3).Scan(&safe)
				if err != nil || !safe {
					t.Fatalf("unsafe role %s or wrong budget: %v", role, err)
				}
				for _, sql := range []string{"CREATE TABLE public.forbidden(id int)", "SELECT * FROM goose_db_version"} {
					_, err = runtime.Exec(ctx, sql)
					var denied *pgconn.PgError
					if !errors.As(err, &denied) || denied.Code != "42501" {
						t.Fatalf("%s expected permission denied: %v", role, err)
					}
				}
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
			for index, tc := range []struct {
				code               string
				failures, attempts int
			}{
				{"40001", 1, 2},
				{"40P01", 2, 3},
				{"40001", 3, 3},
				{"23505", 1, 1},
			} {
				attempts := 0
				id := 10 + index
				err := WithinRetryableTx(ctx, pool, func(tx pgx.Tx) error {
					attempts++
					if _, err := tx.Exec(ctx, "INSERT INTO probe VALUES ($1)", id); err != nil {
						return err
					}
					if attempts <= tc.failures {
						_, err := tx.Exec(ctx, fmt.Sprintf("DO $$ BEGIN RAISE EXCEPTION 'injected' USING ERRCODE = '%s'; END $$", tc.code))
						return fmt.Errorf("after insert: %w", err)
					}
					return nil
				})
				wantRows := tc.attempts - tc.failures
				var conflict *pgconn.PgError
				if attempts != tc.attempts || (wantRows == 1 && err != nil) || (wantRows == 0 && (!errors.As(err, &conflict) || conflict.Code != tc.code)) {
					t.Fatalf("%s attempts=%d err=%v", tc.code, attempts, err)
				}
				var rows int
				if err := pool.QueryRow(ctx, "SELECT count(*) FROM probe WHERE id=$1", id).Scan(&rows); err != nil || rows != wantRows {
					t.Fatalf("%s rows=%d want=%d err=%v", tc.code, rows, wantRows, err)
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

func TestPoolLimit(t *testing.T) {
	for _, tc := range []struct {
		role, n string
		want    int32
	}{
		{API, "5", 9}, {Worker, "3", 8}, {Migrator, "1", 2}, {Worker, "25", 0}, {API, "0", 0}, {API, "bad", 0}, {"postgres", "1", 0},
	} {
		got, err := poolLimit(tc.role, tc.n)
		if got != tc.want || (err != nil) != (tc.want == 0) {
			t.Errorf("%+v got %d %v", tc, got, err)
		}
	}
}
