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
	for _, scenario := range []struct {
		name, shop string
		run        func(*testing.T, string)
	}{
		{"clothing", "20000000-0000-4000-8000-0000000000c1", checkClothing},
		{"confectionery", "20000000-0000-4000-8000-0000000000c2", checkConfectionery},
		{"furniture", "c0000000-0000-4000-8000-000000000002", checkQuotes},
	} {
		t.Run(scenario.name, func(t *testing.T) { checkRegression(t, url, scenario.shop, scenario.run) })
	}
}

// Each configuration shares a fresh database with the full B17 regression suite.
func checkRegression(t *testing.T, url, shop string, run func(*testing.T, string)) {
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
			t.Run("login providers", func(t *testing.T) { checkProviders(t, runtime, u.String()) })
			t.Run("stream", func(t *testing.T) { checkStream(t, runtime, u.String()) })
			t.Run("support", func(t *testing.T) { checkSupport(t, runtime, u.String()) })
			t.Run("bots", func(t *testing.T) { checkBots(t, runtime, u.String()) })
			t.Run("chats", func(t *testing.T) { checkChats(t, runtime, u.String()) })
			t.Run("chat messages", func(t *testing.T) { checkChatMessages(t, runtime, u.String()) })
			t.Run("ownership", func(t *testing.T) { checkOwnership(t, runtime, u.String()) })
			t.Run("setup", func(t *testing.T) { checkSetup(t, runtime, u.String()) })
			t.Run("onboarding", func(t *testing.T) { checkOnboarding(t, runtime, u.String()) })
			t.Run("launch", func(t *testing.T) { checkLaunch(t, runtime, u.String()) })
		}
		if role == Worker {
			u.User = urlpkg.User("postgres")
			t.Run("login cleanup", func(t *testing.T) { checkLoginCleanup(t, runtime, u.String()) })
			t.Run("expiry", func(t *testing.T) { checkExpiry(t, runtime, u.String()) })
			t.Run("events", func(t *testing.T) { checkEvents(t, runtime, u.String()) })
		}
		runtime.Close()
	}
	// The isolated global worker regression needs its own API pool. Both
	// previous runtime pools are closed so this stays within the role budget.
	t.Run("chat stores", func(t *testing.T) { checkChatStores(t, u.String()) })
	t.Run("checkout", func(t *testing.T) { checkCheckout(t, u.String()) })
	t.Run("buyer", func(t *testing.T) { checkBuyer(t, u.String()) })
	t.Run("bot owner", func(t *testing.T) { checkBotOwner(t, u.String()) })
	t.Run("managed bot", func(t *testing.T) { checkManagedBot(t, u.String()) })
	t.Run("profiles", func(t *testing.T) { checkProfiles(t, u.String()) })
	t.Run("payment methods", func(t *testing.T) { checkPaymentMethods(t, u.String()) })
	t.Run("sales policy", func(t *testing.T) { checkSalesPolicy(t, u.String()) })
	t.Run("sales state", func(t *testing.T) { checkSalesState(t, u.String()) })
	t.Run("questions", func(t *testing.T) { checkQuestions(t, u.String()) })
	t.Run("atomic order", func(t *testing.T) { checkAtomicOrder(t, u.String()) })
	t.Run("receipts", func(t *testing.T) { checkReceipts(t, u.String()) })
	t.Run("click", func(t *testing.T) { checkClick(t, u.String()) })
	t.Run("external courier", func(t *testing.T) { checkExternalCourier(t, u.String()) })
	t.Run("scenario", func(t *testing.T) {
		db, err := pgx.Connect(ctx, u.String())
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close(ctx)
		snapshot := func() string {
			var history string
			if err := db.QueryRow(ctx, `SELECT jsonb_agg(v ORDER BY organization_id,store_id,version)::text
 FROM tezroq.settings_versions v WHERE store_id <> $1`, shop).Scan(&history); err != nil {
				t.Fatal(err)
			}
			return history
		}
		before := snapshot()
		run(t, u.String())
		if snapshot() != before {
			t.Fatal("existing settings changed")
		}
		var versions int
		if err := db.QueryRow(ctx, "SELECT count(*) FROM tezroq.settings_versions WHERE store_id=$1 AND version=1", shop).Scan(&versions); err != nil || versions != 1 {
			t.Fatalf("missing initial settings: %v", err)
		}
	})
}
