package database

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events"
)

// checkQuota committed ten creations and rolled one back with the worker offline.
func checkEvents(t *testing.T, p *pgxpool.Pool, url string) {
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot inspect test database")
	}
	defer admin.Close(ctx)
	var id string
	var count int
	if err := admin.QueryRow(ctx, `SELECT count(*),min(id::text) FROM tezroq.outbox WHERE dispatched_at IS NULL`).Scan(&count, &id); err != nil || count != 10 {
		t.Fatalf("pending %d: %v", count, err)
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
}
