package database

import (
	"fmt"
	"net/url"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events"
)

// checkQuota committed ten creations and rolled one back with the worker offline.
func checkEvents(t *testing.T, p *pgxpool.Pool, url string) {
	t.Setenv("TELEGRAM_BOT_TOKEN", "")
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot inspect test database")
	}
	defer admin.Close(ctx)
	var valid bool
	err = admin.QueryRow(ctx, `SELECT indisvalid FROM pg_index
		WHERE indexrelid = 'tezroq.receipt_expiry'::regclass AND indrelid = 'tezroq.inbox'::regclass`).Scan(&valid)
	if err != nil || !valid {
		t.Fatalf("missing or invalid receipt expiry index: %v", err)
	}
	var id string
	var count int
	if err := admin.QueryRow(ctx, `SELECT count(*),min(id::text) FROM tezroq.outbox WHERE dispatched_at IS NULL`).Scan(&count, &id); err != nil || count != 10 {
		t.Fatalf("pending %d: %v", count, err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO tezroq.notification_preferences(organization_id,store_id,user_id,locale,telegram)
VALUES($1,$2,$3,'ru',true)`, seedAtlas, seedChil, seedMulti); err != nil {
		t.Fatal(err)
	}
	sender, err := events.New(p)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := events.Dispatch(ctx, p, sender); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := sender.Insert(ctx, events.Receipt{EventID: id}, nil); err != nil {
		t.Fatal(err)
	}
	// Start a fresh client after enqueue, including a duplicate delivery.
	worker, err := events.New(p)
	if err != nil {
		t.Fatal(err)
	}
	if err := worker.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer worker.Stop(ctx)
	deadline := time.Now().Add(15 * time.Second)
	for {
		var done bool
		err := admin.QueryRow(ctx, `SELECT count(*)=11 AND bool_and(state='completed')
 AND (SELECT count(*) FROM tezroq.inbox WHERE organization_id=$1 AND store_id=$2)=10 FROM jobs.river_job`, seedAtlas, seedChil).Scan(&done)
		if err != nil {
			t.Fatal(err)
		}
		if done {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("expected 11 completed jobs and 10 tenant receipts")
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err := p.QueryRow(ctx, "SELECT count(*) FROM tezroq.inbox").Scan(&count); err != nil || count != 0 {
		t.Fatalf("unscoped receipts %d: %v", count, err)
	}
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.deliveries_log WHERE user_id=$1 AND panel_message LIKE 'Добавлен новый товар%'`, seedMulti).Scan(&count); err != nil || count != 10 {
		t.Fatalf("panel messages %d: %v", count, err)
	}
	if err := p.QueryRow(ctx, "SELECT count(*) FROM tezroq.deliveries_log").Scan(&count); err != nil || count != 0 {
		t.Fatal("unscoped deliveries")
	}
	// Start with seven failures so the real worker exercises the terminal attempt.
	if _, err := admin.Exec(ctx, `CREATE FUNCTION fail_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'fixture failure'; END $$;
 CREATE TRIGGER fail BEFORE INSERT ON tezroq.inbox FOR EACH ROW EXECUTE FUNCTION fail_receipt()`); err != nil {
		t.Fatal(err)
	}
	var job int64
	if err := admin.QueryRow(ctx, `UPDATE jobs.river_job SET attempt=7,state='available',finalized_at=NULL
 WHERE id=(SELECT min(id) FROM jobs.river_job) AND max_attempts=8 RETURNING id`).Scan(&job); err != nil {
		t.Fatal(err)
	}
	wait := func(state string, attempt int) {
		t.Helper()
		until := time.Now().Add(15 * time.Second)
		for time.Now().Before(until) {
			var ok bool
			if err := admin.QueryRow(ctx, `SELECT state::text=$2 AND attempt=$3 FROM jobs.river_job WHERE id=$1`, job, state, attempt).Scan(&ok); err != nil {
				t.Fatal(err)
			}
			if ok {
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatal("expected", state, attempt)
	}
	wait("discarded", 8)
	if _, err := admin.Exec(ctx, "DROP TRIGGER fail ON tezroq.inbox"); err != nil {
		t.Fatal(err)
	}
	replay := func(store, request string) error {
		return events.ReplayCommand(ctx, p, []string{"replay", fmt.Sprint(job), seedAtlas, store, seedMulti, request})
	}
	if events.Replay(ctx, p, job, seedBahor, seedBahorSt, seedMulti, "foreign") == nil {
		t.Fatal("T01 foreign worker replay succeeded")
	}
	wait("discarded", 8)
	if replay(seedYunus, "wrong") == nil || replay(seedChil, "") == nil {
		t.Fatal("invalid replay")
	}
	wait("discarded", 8)
	if err := replay(seedChil, "recovery"); err != nil {
		t.Fatal(err)
	}
	wait("completed", 1)
	if replay(seedChil, "duplicate") == nil {
		t.Fatal("duplicate replay")
	}
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.audit_log WHERE request_id='recovery' AND actor_id=$1 AND store_id=$2 AND diff->>'job_id'=$3`, seedMulti, seedChil, fmt.Sprint(job)).Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	if _, err := admin.Exec(ctx, `UPDATE tezroq.inbox SET completed_at=now()-interval '31 days' WHERE event_id=$1`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, "SELECT tezroq.cleanup_receipts()"); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"outbox", "inbox", "deliveries_log"} {
		if err := admin.QueryRow(ctx, "SELECT count(*) FROM tezroq."+table).Scan(&count); err != nil || count != 9 {
			t.Fatal(table, count, err)
		}
	}

}

// Checkout committed with the previous River worker stopped. Order events
// produce receipts only. checkEvents exercises Telegram fallback for quotas.
func checkOrderRecovery(t *testing.T, admin *pgx.Conn, dsn, order string) {
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	var id string
	must(admin.QueryRow(ctx, `SELECT id::text FROM tezroq.outbox
 WHERE order_id=$1 AND kind='order.created.v1' AND dispatched_at IS NULL`, order).Scan(&id))
	u, err := url.Parse(dsn)
	must(err)
	u.User = url.User(Worker)
	pool, err := Open(ctx, u.String(), Worker, "1", 2*time.Second)
	must(err)
	defer pool.Close()
	sender, err := events.New(pool)
	must(err)
	for range 2 {
		must(events.Dispatch(ctx, pool, sender))
	}
	_, err = sender.Insert(ctx, events.Receipt{EventID: id}, nil)
	must(err)
	worker, err := events.New(pool)
	must(err)
	start := time.Now()
	must(worker.Start(ctx))
	defer worker.Stop(ctx)
	for {
		var done bool
		must(admin.QueryRow(ctx, `SELECT count(*)=2 AND bool_and(state='completed')
 FROM jobs.river_job WHERE args->>'event_id'=$1`, id).Scan(&done))
		if done {
			break
		}
		if time.Since(start) > 15*time.Second {
			t.Fatal("order jobs did not drain")
		}
		time.Sleep(100 * time.Millisecond)
	}
	var count int
	must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.orders o
 JOIN tezroq.outbox e ON e.order_id=o.id
 JOIN tezroq.inbox i ON i.event_id=e.id AND i.store_id=o.store_id AND i.organization_id=o.organization_id
 WHERE o.id=$1 AND e.id=$2 AND e.dispatched_at IS NOT NULL AND i.consumer='receipt'`, order, id).Scan(&count))
	if count != 1 {
		t.Fatalf("expected one retained order receipt, got %d", count)
	}
	t.Logf("T07: 1 pending event, 2 completed jobs, 0 remaining, 1 order receipt in %s", time.Since(start))
}
