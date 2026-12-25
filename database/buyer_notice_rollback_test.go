package database

import (
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// The claim-function migration can be reversed without touching facts.
// Removing the fact table itself must fail on a nonempty database.
func TestBuyerNoticeClaimRollback(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL for a disposable PostgreSQL cluster")
	}
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	admin, err := pgx.Connect(ctx, dsn)
	must(err)
	defer admin.Close(ctx)
	name := fmt.Sprintf("notice_rollback_%d", time.Now().UnixNano())
	must(execOK(admin.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate")))
	defer func() { _, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)") }()
	u, err := url.Parse(dsn)
	must(err)
	u.Path = "/" + name
	super, err := pgx.Connect(ctx, u.String())
	must(err)
	defer super.Close(ctx)
	u.User = url.User(Migrator)
	pool, err := Open(ctx, u.String(), Migrator, "1", 2*time.Second)
	must(err)
	defer pool.Close()
	must(Migrate(ctx, pool))
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	files, err := fs.Sub(migrations, "migrations")
	must(err)
	p, err := goose.NewProvider(goose.DialectPostgres, db, files)
	must(err)
	const org, shop, actor, order = "10000000-0000-4000-8000-00000000c141", "20000000-0000-4000-8000-00000000c141", "30000000-0000-4000-8000-00000000c141", "40000000-0000-4000-8000-00000000c141"
	must(execOK(super.Exec(ctx, `INSERT INTO tezroq.organizations(id,name) VALUES($1,'notice rollback fixture')`, org)))
	must(execOK(super.Exec(ctx, `INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES($1,$2,'fixture','notice-rollback')`, org, shop)))
	must(execOK(super.Exec(ctx, `INSERT INTO tezroq.users(id,email) VALUES($1,'notice-rollback@example.org')`, actor)))
	must(execOK(super.Exec(ctx, `INSERT INTO tezroq.reservations(organization_id,store_id,id,actor_id,batch_hash,expires_at) VALUES($1,$2,$3,$4,decode(repeat('ab',32),'hex'),now()+interval '1 hour')`, org, shop, order, actor)))
	must(execOK(super.Exec(ctx, `INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total) VALUES($1,$2,$3,$4,'fixture',decode(repeat('ab',32),'hex'),$3,'fixture','UZS',100)`, org, shop, order, actor)))
	must(execOK(super.Exec(ctx, `INSERT INTO tezroq.buyer_notice_events(organization_id,store_id,event_key,kind,order_id,telegram_id,actor_id) VALUES($1,$2,'created:fixture','created',$3,'8101',$4)`, org, shop, order, actor)))
	// Migration 116 adds orders.number, and its rollback removes this column.
	snapshot := func() (string, string, string) {
		t.Helper()
		var events, orders, holds string
		must(super.QueryRow(ctx, `SELECT
 (SELECT jsonb_agg(to_jsonb(x))::text FROM tezroq.buyer_notice_events x),
 (SELECT jsonb_agg(to_jsonb(x)-'number')::text FROM tezroq.orders x),
 (SELECT jsonb_agg(to_jsonb(x))::text FROM tezroq.reservations x)`).Scan(&events, &orders, &holds))
		return events, orders, holds
	}
	events, orders, holds := snapshot()
	unchanged := func() {
		t.Helper()
		e, o, h := snapshot()
		if e != events || o != orders || h != holds {
			t.Fatal("migration altered existing notice, order or reservation")
		}
	}
	_, err = p.DownTo(ctx, 99)
	must(err)
	unchanged()
	if _, err = p.DownTo(ctx, 98); err == nil {
		t.Fatal("destructive removal of existing notices was permitted")
	}
	unchanged()
	must(Migrate(ctx, pool))
	unchanged()
}
