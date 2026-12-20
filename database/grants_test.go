package database

import (
	"fmt"
	urlpkg "net/url"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// Runtime roles must reach tables that tezroq_migrate creates after migration.
func TestRuntimeGrants(t *testing.T) {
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
	name := fmt.Sprintf("grants_%d", time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate"); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, err := admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)"); err != nil {
			t.Error(err)
		}
	}()
	u, err := urlpkg.Parse(url)
	if err != nil {
		t.Fatal("invalid test URL")
	}
	u.Path = "/" + name
	u.User = urlpkg.User(Migrator)
	owner, err := Open(ctx, u.String(), Migrator, "1", 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	if err := Migrate(ctx, owner); err != nil {
		t.Fatal(err)
	}
	t.Run("row level security", func(t *testing.T) { checkRowSecurity(t, owner) })
	if _, err := owner.Exec(ctx, "CREATE TABLE tezroq.grant_probe(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, note text)"); err != nil {
		t.Fatal(err)
	}
	for _, role := range []string{API, Worker} {
		u.User = urlpkg.User(role)
		runtime, err := Open(ctx, u.String(), role, "1", 2*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		var primary bool
		if err := runtime.QueryRow(ctx, "SELECT primary_node FROM tezroq.readiness").Scan(&primary); err != nil || !primary {
			t.Fatalf("%s cannot read readiness view: %v", role, err)
		}
		var id int64
		if err := runtime.QueryRow(ctx, "INSERT INTO tezroq.grant_probe(note) VALUES ($1) RETURNING id", role).Scan(&id); err != nil {
			t.Fatalf("%s cannot insert into a migrated table: %v", role, err)
		}
		if _, err := runtime.Exec(ctx, "UPDATE tezroq.grant_probe SET note = note WHERE id = $1", id); err != nil {
			t.Fatalf("%s cannot update: %v", role, err)
		}
		if _, err := runtime.Exec(ctx, "DELETE FROM tezroq.grant_probe WHERE id = $1", id); err != nil {
			t.Fatalf("%s cannot delete: %v", role, err)
		}
		if role == API {
			t.Run("login", func(t *testing.T) { checkLogin(t, runtime) })
			u.User = urlpkg.User("postgres")
			t.Run("organization", func(t *testing.T) { checkOrganization(t, runtime, u.String()) })
			t.Run("store", func(t *testing.T) { checkStore(t, runtime, u.String()) })
			t.Run("multistore", func(t *testing.T) { checkMultiStore(t, runtime, u.String()) })
			t.Run("roles", func(t *testing.T) { checkRoles(t, runtime, u.String()) })
			t.Run("staff", func(t *testing.T) { checkStaff(t, runtime, u.String()) })
			t.Run("stream", func(t *testing.T) { checkStream(t, runtime, u.String()) })
		}
		if role == Worker {
			u.User = urlpkg.User("postgres")
			t.Run("expiry", func(t *testing.T) { checkExpiry(t, runtime, u.String()) })
			t.Run("events", func(t *testing.T) { checkEvents(t, runtime, u.String()) })
		}
		runtime.Close()
	}
	t.Run("checkout", func(t *testing.T) { checkCheckout(t, u.String()) })
	t.Run("quotes", func(t *testing.T) { checkQuotes(t, u.String()) })
	t.Run("clothing", func(t *testing.T) { checkClothing(t, u.String()) })
	t.Run("confectionery", func(t *testing.T) { checkConfectionery(t, u.String()) })
}
