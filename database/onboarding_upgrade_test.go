package database

import (
	"fmt"
	"io/fs"
	urlpkg "net/url"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// A migration from 104 preserves known former names, not every value in an
// audit record. RLS remains forced after the transactional backfill.
func TestAddressHistoryUpgrade(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("disposable PostgreSQL required")
	}
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	name := fmt.Sprintf("address_upgrade_%d", time.Now().UnixNano())
	if _, err = admin.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate"); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, e := admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)"); e != nil {
			t.Error(e)
		}
	}()
	u, err := urlpkg.Parse(url)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	u.User = urlpkg.User(Migrator)
	pool, err := Open(ctx, u.String(), Migrator, "1", 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, db, files)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = provider.UpTo(ctx, 104); err != nil {
		t.Fatal(err)
	}
	u.User = urlpkg.User("postgres")
	data, err := pgx.Connect(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer data.Close(ctx)
	const org = "00000000-aaaa-4000-8000-000000000001"
	const shop = "00000000-aaaa-4000-8000-000000000002"
	const actor = "00000000-aaaa-4000-8000-000000000003"
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := data.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	exec("INSERT INTO tezroq.organizations(id,name) VALUES($1,'Legacy')", org)
	exec("INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES($1,$2,'Legacy','current-address')", org, shop)
	exec("INSERT INTO tezroq.users(id,email) VALUES($1,'address-upgrade@example.org')", actor)
	exec(`INSERT INTO tezroq.audit_log(organization_id,store_id,actor_id,request_id,action,resource,resource_id,diff)
 VALUES($1,$2,$3,'test','UPDATE','stores',$2,'{"slug":{"before":"former-address","after":"current-address"}}'),
 ($1,$2,$3,'test','UPDATE','products',$2,'{"slug":{"before":"not-a-store-address","after":"another-product"}}')`, org, shop, actor)
	if _, err = provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = data.QueryRow(ctx, "SELECT count(*) FROM tezroq.store_address_history WHERE slug IN ('current-address','former-address')").Scan(&count); err != nil || count != 2 {
		t.Fatal("history missing", count, err)
	}
	if err = data.QueryRow(ctx, "SELECT count(*) FROM tezroq.store_address_history WHERE slug='not-a-store-address'").Scan(&count); err != nil || count != 0 {
		t.Fatal("unrelated value reserved", count, err)
	}
	var forced bool
	if err = data.QueryRow(ctx, "SELECT relforcerowsecurity FROM pg_class WHERE oid='tezroq.audit_log'::regclass").Scan(&forced); err != nil || !forced {
		t.Fatal("audit RLS was not restored", err)
	}
	if err = data.QueryRow(ctx, "SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid='tezroq.store_address_history'::regclass").Scan(&forced); err != nil || !forced {
		t.Fatal("address history RLS is not enforced", err)
	}
}
