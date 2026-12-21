package database

import (
	"errors"
	"math/rand/v2"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
)

func checkInventory(t *testing.T, tx pgx.Tx, product string) {
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	const warehouse = "e0000000-0000-4000-8000-000000000001"
	var other, variant string
	must(tx.QueryRow(ctx, `INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,name)
 SELECT organization_id,store_id,branch_id,'Second' FROM tezroq.warehouses WHERE id=$1 RETURNING id`, warehouse).Scan(&other))
	must(tx.QueryRow(ctx, "SELECT id FROM tezroq.variants WHERE product_id=$1 LIMIT 1", product).Scan(&variant))
	hand, held, moved := 0, 0, 0
	step := 0
	apply := func(kind string, n int) {
		t.Helper()
		step++
		m := inventory.Movement{Kind: kind, Warehouse: warehouse, Variant: variant, Quantity: strconv.Itoa(n)}
		if kind == "transfer" {
			m.Destination = other
		}
		run := func() error { return inventory.Apply(ctx, tx, seedMulti, seedAtlas, seedChil, strconv.Itoa(step), m) }
		h, r, d := hand, held, moved
		switch kind {
		case "receipt", "return":
			h += n
		case "issue":
			h -= n
		case "count":
			h = n
		case "reserve":
			r += n
		case "release":
			r -= n
		case "handover":
			h -= n
			r -= n
		case "transfer":
			h -= n
			d += n
		}
		if h < r || r < 0 {
			if err := run(); !errors.Is(err, inventory.ErrStock) {
				t.Fatalf("%d %s expected rejection, got %v", step, kind, err)
			}
		} else {
			must(run())
			if step <= 10 {
				must(run())
				m.Quantity = "999"
				if !errors.Is(run(), inventory.ErrConflict) {
					t.Fatal("key conflict accepted")
				}
			}
			hand, held, moved = h, r, d
		}
		var ok bool
		must(tx.QueryRow(ctx, `SELECT count(*)=CASE WHEN $3::int>0 THEN 2 ELSE 1 END AND
 bool_and(on_hand=dh AND reserved=dr AND on_hand=CASE WHEN warehouse_id=$1 THEN $2::int ELSE $3::int END
 AND reserved=CASE WHEN warehouse_id=$1 THEN $4::int ELSE 0 END)
 FROM tezroq.stock_balances LEFT JOIN
 (SELECT warehouse_id,variant_id,sum(hand_delta) dh,sum(reserved_delta) dr FROM tezroq.stock_movements GROUP BY warehouse_id,variant_id) m
 USING(warehouse_id,variant_id) WHERE variant_id=$5`, warehouse, hand, moved, held, variant).Scan(&ok))
		if !ok {
			t.Fatalf("ledger mismatch at %d %s", step, kind)
		}
	}
	apply("receipt", 10)
	apply("issue", 2)
	apply("count", 9)
	apply("transfer", 2)
	apply("reserve", 5)
	apply("transfer", 3)
	apply("release", 1)
	apply("handover", 4)
	apply("return", 1)
	rng := rand.New(rand.NewPCG(53, 11))
	kinds := []string{"receipt", "issue", "count", "transfer", "reserve", "release", "handover", "return"}
	for range 1000 {
		apply(kinds[rng.IntN(len(kinds))], 1+rng.IntN(10))
	}
}

func checkReservations(t *testing.T, p *pgxpool.Pool, admin *pgx.Conn) {
	ctx := t.Context()
	const warehouse = "e0000000-0000-4000-8000-000000000001"
	var ids []string
	err := admin.QueryRow(ctx, `WITH category AS (
 INSERT INTO tezroq.categories(organization_id,store_id,name) VALUES($1,$2,'Reservations') RETURNING id
 ), products AS (
 INSERT INTO tezroq.products(organization_id,store_id,category_id,name,unit)
 SELECT $1,$2,id,'Item '||n,'pcs' FROM category CROSS JOIN generate_series(1,3) n RETURNING id,name
 ), variants AS (
 INSERT INTO tezroq.variants(organization_id,store_id,product_id,sku,combination)
 SELECT $1,$2,id,name,'{}' FROM products RETURNING id
 ) SELECT array_agg(id::text ORDER BY id) FROM variants`, seedAtlas, seedChil).Scan(&ids)
	if err != nil || len(ids) != 3 {
		t.Fatalf("fixture: %v", err)
	}
	var lines []inventory.ReservationLine
	for i, id := range ids {
		lines = append(lines, inventory.ReservationLine{Key: "batch-" + strconv.Itoa(i), Warehouse: warehouse, Variant: id, Quantity: "1"})
	}
	lines[2].Quantity = "2" // Last in lock order, after two successful updates.
	slices.Reverse(lines)
	err = WithinTx(ctx, p, func(tx pgx.Tx) error {
		for i, id := range ids {
			m := inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: id, Quantity: "1"}
			if err := inventory.Apply(ctx, tx, seedMulti, seedAtlas, seedChil, "setup-"+strconv.Itoa(i), m); err != nil {
				return err
			}
		}
		if err := inventory.Reserve(ctx, tx, seedMulti, seedAtlas, seedChil, lines); !errors.Is(err, inventory.ErrStock) {
			t.Errorf("expected insufficient stock, got %v", err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	check := func(want int) {
		t.Helper()
		var ok bool
		err := admin.QueryRow(ctx, `SELECT count(*)=3 AND bool_and(on_hand=1 AND reserved=CASE WHEN variant_id=$1 THEN $2::int ELSE 0 END)
 AND (SELECT count(*) FROM tezroq.stock_movements WHERE kind='reserve' AND variant_id::text=ANY($3))=$2::int
 FROM tezroq.stock_balances WHERE variant_id::text=ANY($3)`, ids[0], want, ids).Scan(&ok)
		if err != nil || !ok {
			t.Fatalf("balances or ledger differ from %d reservations: %v", want, err)
		}
	}
	check(0)
	const attempts = 50
	start := make(chan struct{})
	results := make(chan error, attempts)
	var ready sync.WaitGroup
	ready.Add(attempts)
	for i := range attempts {
		go func() {
			line := inventory.ReservationLine{Key: "race-" + strconv.Itoa(i), Warehouse: warehouse, Variant: ids[0], Quantity: "1"}
			ready.Done()
			<-start
			results <- WithinTx(ctx, p, func(tx pgx.Tx) error {
				return inventory.Reserve(ctx, tx, seedMulti, seedAtlas, seedChil, []inventory.ReservationLine{line})
			})
		}()
	}
	ready.Wait()
	close(start)
	wins := 0
	for range attempts {
		if err := <-results; err == nil {
			wins++
		} else if !errors.Is(err, inventory.ErrStock) {
			t.Errorf("unexpected reservation error: %v", err)
		}
	}
	if wins != 1 {
		t.Fatalf("got %d successful reservations, want 1", wins)
	}
	check(1)
	lines[0].Quantity = "1"
	for _, ttl := range []time.Duration{time.Hour, 2 * time.Hour} {
		err = WithinTx(ctx, p, func(tx pgx.Tx) error {
			return inventory.ReserveWithTTL(ctx, tx, seedMulti, seedAtlas, seedChil, lines[:2], ttl)
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	tag, err := admin.Exec(ctx, `UPDATE tezroq.reservations SET status='confirmed', expires_at=clock_timestamp()-interval '1 minute' WHERE expires_at BETWEEN clock_timestamp()+interval '59 minutes' AND clock_timestamp()+interval '60 minutes'`)
	if err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("custom deadline changed on retry: %v %v", tag, err)
	}
	t.Run("T11", func(t *testing.T) {
		var slot string
		if err := admin.QueryRow(ctx, `INSERT INTO tezroq.calendar_slots(organization_id,store_id,starts_at,capacity)
 VALUES($1,$2,now()+interval '1 day',2) RETURNING id`, seedAtlas, seedChil).Scan(&slot); err != nil {
			t.Fatal(err)
		}
		book := func(i int) error {
			var result error
			err := WithinTx(ctx, p, func(tx pgx.Tx) error {
				line := inventory.ReservationLine{Key: "scheduled-" + strconv.Itoa(i), Warehouse: warehouse, Variant: ids[1+i%2], Quantity: "1"}
				_, result = inventory.ReserveScheduledOrder(ctx, tx, seedMulti, seedAtlas, seedChil, []inventory.ReservationLine{line}, inventory.SlotRequest{ID: slot, Units: 2})
				return nil // Commit even on rejection to verify savepoint rollback.
			})
			if err != nil {
				return err
			}
			return result
		}
		if err := book(0); !errors.Is(err, inventory.ErrStock) {
			t.Fatalf("expected stock rejection: %v", err)
		}
		if err := WithinTx(ctx, p, func(tx pgx.Tx) error {
			for i, id := range ids[1:] {
				if err := inventory.Apply(ctx, tx, seedMulti, seedAtlas, seedChil, "calendar-"+strconv.Itoa(i), inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: id, Quantity: "50"}); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		// A delayed sweep must not make an expired slot look full.
		var stale string
		if err := admin.QueryRow(ctx, `INSERT INTO tezroq.reservations(organization_id,store_id,actor_id,batch_hash,expires_at,slot_id,slot_units)
 VALUES($1,$2,$3,'stale',now()-interval '1 minute',$4,2) RETURNING id`, seedAtlas, seedChil, seedMulti, slot).Scan(&stale); err != nil {
			t.Fatal(err)
		}
		start := make(chan struct{})
		type outcome struct {
			i   int
			err error
		}
		done := make(chan outcome, attempts)
		for i := range attempts {
			go func() { <-start; done <- outcome{i, book(i)} }()
		}
		close(start)
		winner := -1
		for range attempts {
			r := <-done
			if r.err == nil {
				if winner >= 0 {
					t.Error("oversold slot")
				}
				winner = r.i
			} else if !errors.Is(r.err, inventory.ErrCapacity) {
				t.Errorf("unexpected rejection: %v", r.err)
			}
		}
		if _, err := admin.Exec(ctx, "DELETE FROM tezroq.reservations WHERE id=$1", stale); err != nil {
			t.Fatal(err)
		}
		if winner < 0 {
			t.Fatal("no winner")
		}
		if err := book(winner); err != nil {
			t.Fatal(err)
		}
		var ok bool
		if err := admin.QueryRow(ctx, `SELECT sum(reserved)=3 AND
 (SELECT count(*)=1 FROM tezroq.reservations WHERE slot_id=$1)
 FROM tezroq.stock_balances WHERE variant_id::text=ANY($2)`, slot, ids[1:]).Scan(&ok); err != nil || !ok {
			t.Fatalf("partial hold: %v", err)
		}
		if _, err := admin.Exec(ctx, "UPDATE tezroq.reservations SET status='confirmed' WHERE slot_id=$1", slot); err != nil {
			t.Fatal(err)
		}
	})
}

func checkExpiry(t *testing.T, p *pgxpool.Pool, url string) {
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("test connection failed")
	}
	defer admin.Close(ctx)
	if err = inventory.Sweep(ctx, p); err != nil {
		t.Fatal(err)
	}
	tag, err := admin.Exec(ctx, `UPDATE tezroq.reservations SET expires_at=clock_timestamp()-interval '1 minute'
 WHERE status='active' AND expires_at BETWEEN clock_timestamp()+interval '14 minutes' AND clock_timestamp()+interval '15 minutes'`)
	if err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("default deadline: %v, %v", tag, err)
	}
	// A full page of broken holds must not starve the next deadline.
	_, err = admin.Exec(ctx, `INSERT INTO tezroq.reservations(organization_id,store_id,actor_id,batch_hash,expires_at)
 SELECT organization_id,store_id,actor_id,convert_to('broken-'||n,'UTF8'),now()-interval '2 hours'
 FROM (SELECT * FROM tezroq.reservations WHERE status='active' LIMIT 1) r CROSS JOIN generate_series(1,100) n;
 ALTER TABLE tezroq.reservations ADD CONSTRAINT broken_page CHECK(status!='released' OR substring(batch_hash from 1 for 7)!='broken-'::bytea) NOT VALID`)
	if err != nil {
		t.Fatal(err)
	}
	if inventory.Sweep(ctx, p) == nil {
		t.Fatal("missing sweep error")
	}
	var released bool
	if err = admin.QueryRow(ctx, "SELECT count(*)=1 FROM tezroq.stock_movements WHERE request_key LIKE 'expiry/%'").Scan(&released); err != nil || !released {
		t.Fatal("later hold starved", err)
	}
	if _, err = admin.Exec(ctx, "ALTER TABLE tezroq.reservations DROP CONSTRAINT broken_page; DELETE FROM tezroq.reservations WHERE substring(batch_hash from 1 for 7)='broken-'::bytea"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err = inventory.Sweep(ctx, p); err != nil {
			t.Fatal(err)
		}
	}
	var ok bool
	err = admin.QueryRow(ctx, `SELECT count(*)=1 AND bool_and(b.on_hand=1 AND b.reserved=0 AND m.reserved_delta=-1)
 FROM tezroq.stock_movements m JOIN tezroq.stock_balances b USING(organization_id,store_id,warehouse_id,variant_id)
 WHERE m.kind='release' AND m.request_key LIKE 'expiry/%'`).Scan(&ok)
	if err != nil || !ok {
		t.Fatalf("expected one release and restored availability: %v", err)
	}
}
