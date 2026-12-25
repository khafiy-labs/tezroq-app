package database

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
)

func checkCheckout(t *testing.T, dsn string) {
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
	u, err := url.Parse(dsn)
	must(err)
	u.User = url.User(API)
	pool, err := Open(ctx, u.String(), API, "2", 2*time.Second)
	must(err)
	defer pool.Close()
	var variant, warehouse string
	// The reservation tests also leave two variants with 50+ units for
	// calendar contention. The checkout suite must use the one-unit balance
	// restored by checkExpiry, not an arbitrary available variant.
	must(admin.QueryRow(ctx, `SELECT b.variant_id,b.warehouse_id
 FROM tezroq.stock_balances b JOIN tezroq.stock_movements m USING(organization_id,store_id,warehouse_id,variant_id)
 WHERE b.store_id=$1 AND b.on_hand=1 AND b.reserved=0 AND m.kind='release' AND m.request_key LIKE 'expiry/%'`, seedChil).Scan(&variant, &warehouse))
	publish := func() {
		must(execOK(admin.Exec(ctx, `UPDATE tezroq.products SET status='published' WHERE id=(SELECT product_id FROM tezroq.variants WHERE id=$1)`, variant)))
	}
	publish()
	s := cart.Service{Scope: cart.Scope{OrganizationID: seedAtlas, StoreID: seedChil, Currency: "UZS"}, Book: pricing.Book{variant: {Currency: "UZS", Unit: "pcs", Minor: 45_000_000}}}
	d, err := s.Manual([]cart.ManualLine{{ID: "a", Item: pricing.Selection{VariantID: variant, Quantity: "1", Unit: "pcs"}}})
	must(err)
	r := cart.CheckoutRequest{Draft: d, Warehouse: warehouse, Address: "old", Contact: "fixture", PricingRevision: d.Estimate.Version}
	s.Rates = cart.DeliveryRates{Zones: map[string]int64{"east": 100}, FreeFrom: 45_000_000}
	r.Delivery = &cart.Delivery{Phone: "900000001", Zone: "east"}
	r.Profile = &customer.Profile{Name: "Test", Phone: "90 000 00 00", Tags: []string{"new"}, Consents: map[string]bool{"marketing": false}}
	must(admin.QueryRow(ctx, "SELECT coalesce(max(version),0) FROM tezroq.settings_versions WHERE store_id=$1", seedChil).Scan(&r.SettingsVersion))
	t.Run("checkout100", func(t *testing.T) {
		must := func(err error) {
			t.Helper()
			if err != nil {
				t.Fatal(err)
			}
		}
		cfg, err := pgx.ParseConfig(u.String())
		must(err)
		counter := new(queryCount)
		cfg.Tracer = counter
		conn, err := pgx.ConnectConfig(ctx, cfg)
		must(err)
		defer conn.Close(ctx)
		tx, err := conn.Begin(ctx)
		must(err)
		defer tx.Rollback(ctx)
		must(store.Scope(ctx, tx, seedMulti, seedAtlas, seedChil))
		_, err = tx.Exec(ctx, `UPDATE tezroq.stock_balances SET on_hand=reserved+100 WHERE warehouse_id=$1 AND variant_id=$2`, warehouse, variant)
		must(err)
		lines := make([]cart.ManualLine, 100)
		for i := range lines {
			lines[i] = cart.ManualLine{ID: strconv.Itoa(i), Item: pricing.Selection{VariantID: variant, Quantity: "1", Unit: "pcs"}}
		}
		bulk := r
		bulk.Draft, err = s.Manual(lines)
		must(err)
		bulk.PricingRevision = bulk.Draft.Estimate.Version
		trial, err := tx.Begin(ctx)
		must(err)
		counter.calls = 0
		id, err := s.Checkout(ctx, trial, seedMulti, "bulk100", bulk)
		must(err)
		t.Logf("checkout100: %d SQL calls", counter.calls)
		if counter.calls > 40 {
			t.Fatalf("checkout used %d SQL calls", counter.calls)
		}
		var remaining string
		must(tx.QueryRow(ctx, `SELECT (on_hand-reserved)::text FROM tezroq.stock_balances WHERE warehouse_id=$1 AND variant_id=$2`, warehouse, variant).Scan(&remaining))
		if strings.Trim(remaining, "0.") != "" {
			t.Fatal("batch reserved wrong total")
		}
		var count int
		must(tx.QueryRow(ctx, `SELECT count(*) FROM tezroq.order_items WHERE order_id=$1`, id).Scan(&count))
		if count != 100 {
			t.Fatalf("got %d items", count)
		}
		must(trial.Rollback(ctx))
		if counter.batch.SQL == "" {
			t.Fatal("missing batch reservation")
		}
		rows, err := tx.Query(ctx, "EXPLAIN (ANALYZE, BUFFERS) "+counter.batch.SQL, counter.batch.Args...)
		must(err)
		plan, err := pgx.CollectRows(rows, pgx.RowTo[string])
		must(err)
		for _, line := range plan {
			if strings.Contains(line, "Execution Time:") || strings.Contains(line, "Update on stock_balances") || strings.Contains(line, "Insert on stock_movements") || strings.Contains(line, "Function Scan") || strings.HasPrefix(line, "  Buffers:") {
				t.Log(line)
			}
		}
	})
	run := func() (string, error) {
		var id string
		err := WithinTx(ctx, pool, func(tx pgx.Tx) error {
			var e error
			id, e = s.Checkout(ctx, tx, seedMulti, "same", r)
			return e
		})
		return id, err
	}
	r.PricingRevision = "stale"
	if _, err = run(); !errors.Is(err, pricing.ErrPriceChanged) {
		t.Fatalf("expected changed price: %v", err)
	}
	r.PricingRevision = d.Estimate.Version
	r.Media = []string{variant}
	if _, err = run(); !errors.Is(err, cart.ErrForbidden) {
		t.Fatalf("expected media denial: %v", err)
	}
	r.Media = nil
	_, err = admin.Exec(ctx, "ALTER TABLE tezroq.outbox ADD CONSTRAINT reject_checkout CHECK(order_id IS NULL)")
	must(err)
	if _, err = run(); err == nil {
		t.Fatal("expected outbox rejection")
	}
	_, err = admin.Exec(ctx, "ALTER TABLE tezroq.outbox DROP CONSTRAINT reject_checkout")
	must(err)
	type result struct {
		id  string
		err error
	}
	results := make(chan result, 20)
	for range 20 {
		go func() {
			id, e := run()
			for retry := 0; errors.Is(e, cart.ErrPending) && retry < 50; retry++ {
				time.Sleep(time.Millisecond)
				id, e = run()
			}
			results <- result{id, e}
		}()
	}
	var first string
	for i := range 20 {
		got := <-results
		id, err := got.id, got.err
		must(err)
		if i == 0 {
			first = id
		}
		if id == "" || id != first {
			t.Fatal("inconsistent order")
		}
	}
	t.Run("orders10k", func(t *testing.T) {
		must := func(err error) {
			t.Helper()
			if err != nil {
				t.Fatal(err)
			}
		}
		tx, err := admin.Begin(ctx)
		must(err)
		defer tx.Rollback(ctx)
		_, err = tx.Exec(ctx, `WITH holds AS (
 INSERT INTO tezroq.reservations(organization_id,store_id,actor_id,batch_hash,expires_at)
 SELECT $1,$2,$3,sha256(('bench-'||n)::bytea),now()+interval '1 hour'
 FROM generate_series(1,10000-(SELECT count(*) FROM tezroq.orders WHERE organization_id=$1 AND store_id=$2)) n RETURNING *
 ), purchases AS (
 INSERT INTO tezroq.orders(organization_id,store_id,actor_id,request_key,request_hash,reservation_id,contact,currency,total,branch_id)
 SELECT h.organization_id,h.store_id,h.actor_id,h.id::text,h.batch_hash,h.id,'fixture','UZS',0,o.branch_id
 FROM holds h JOIN tezroq.orders o ON o.id=$4 RETURNING *)
 INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason)
 SELECT organization_id,store_id,id,1,actor_id,'pending','fixture' FROM purchases`, seedAtlas, seedChil, seedMulti, first)
		must(err)
		_, err = tx.Exec(ctx, "ANALYZE tezroq.orders; ANALYZE tezroq.order_history; SET LOCAL ROLE tezroq_api")
		must(err)
		must(store.Scope(ctx, tx, seedMulti, seedAtlas, seedChil))
		rows, err := tx.Query(ctx, "EXPLAIN (ANALYZE, BUFFERS) "+dbsql.ListOrders, true, seedAtlas, seedChil, nil, "", "", nil, "", nil, 26)
		must(err)
		plan, err := pgx.CollectRows(rows, pgx.RowTo[string])
		must(err)
		found := false
		for _, line := range plan {
			if strings.Contains(line, "Index") && strings.Contains(line, " on orders ") {
				found = true
			}
			if !strings.Contains(line, "Cond:") && !strings.Contains(line, "Filter:") {
				t.Log(line)
			}
		}
		if !found {
			t.Fatal("order page did not use an index")
		}
	})
	t.Run("T07", func(t *testing.T) { checkOrderRecovery(t, admin, dsn, first) })
	// The same contact may belong to multiple people and organizations.
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		for _, org := range []string{seedAtlas, seedBahor} {
			if _, err := tx.Exec(ctx, "SELECT set_config('app.organization_id',$1,true)", org); err != nil {
				return err
			}
			if _, err := customer.Create(ctx, tx, org, "manual", r.Contact, "", r.Profile); err != nil {
				return err
			}
			var count int
			if err := tx.QueryRow(ctx, `SELECT count(DISTINCT customer_id) FROM tezroq.customer_channels WHERE kind='phone' AND value='+998900000000'`).Scan(&count); err != nil {
				return err
			}
			if (org == seedAtlas && count != 2) || (org == seedBahor && count != 1) {
				return errors.New("profile merge or tenant leak")
			}
		}
		return nil
	}))
	r.Contact = "changed"
	if _, err = run(); !errors.Is(err, cart.ErrConflict) {
		t.Fatalf("expected conflict: %v", err)
	}
	var ok bool
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.orders WHERE total=45000000)=1
 AND (SELECT count(*) FROM tezroq.order_history WHERE order_id=$1)=1
 AND (SELECT count(*) FROM tezroq.customer_orders h
 JOIN tezroq.customers c ON (c.organization_id,c.id)=(h.organization_id,h.customer_id)
 JOIN tezroq.customer_channels p ON p.organization_id=c.organization_id AND p.customer_id=c.id
 JOIN tezroq.orders o ON o.id=h.order_id AND o.recipient_phone='+998900000001' AND o.delivery_zone='east' AND o.delivery_minor=0
 JOIN tezroq.consents s ON s.organization_id=c.organization_id AND s.customer_id=c.id
 WHERE h.order_id=$1 AND NOT EXISTS (SELECT FROM tezroq.addresses a WHERE a.organization_id=c.organization_id AND a.customer_id=c.id) AND p.kind='phone' AND p.value='+998900000000' AND NOT s.granted AND c.tags[1]='new' AND c.source='manual')=1
 AND (SELECT count(*) FROM tezroq.outbox WHERE order_id=$1)=1
 AND (SELECT count(*) FROM tezroq.stock_movements WHERE request_key LIKE 'checkout/%')=1`, first).Scan(&ok))
	if !ok {
		t.Fatal("expected one checkout and no partial writes")
	}
	rec := payment.Recorder{Organization: seedAtlas, Store: seedChil, Actor: seedMulti}
	for _, status := range []string{"active", "released"} {
		t.Run("late payment/"+status, func(t *testing.T) {
			tx, err := admin.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback(ctx)
			check := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			_, err = tx.Exec(ctx, `UPDATE tezroq.reservations SET expires_at=clock_timestamp()-interval '1 minute',status=$2
 WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, first, status)
			check(err)
			_, err = tx.Exec(ctx, "SET LOCAL ROLE tezroq_api")
			check(err)
			f := payment.Fake{Recorder: rec, Secret: make([]byte, 32)}
			e := payment.Event{Amount: payment.Amount{Order: first, Currency: "UZS", Minor: 45_000_000}, Merchant: seedChil, Transaction: "late", Status: "succeeded"}
			for range 2 {
				_, err = f.Callback(ctx, tx, e.Amount, e, f.Sign(e))
				check(err)
			}
			_, err = tx.Exec(ctx, "RESET ROLE")
			check(err)
			var valid bool
			var reservation string
			check(tx.QueryRow(ctx, `SELECT reservation_id,status='pending' AND stock_review_at IS NOT NULL
 AND (SELECT count(*) FROM tezroq.outbox WHERE order_id=$1 AND kind='order.stock_review_required.v1')=1
 AND (SELECT sum(amount_minor) FROM tezroq.payments WHERE order_id=$1)=45000000
 FROM tezroq.orders WHERE id=$1`, first).Scan(&reservation, &valid))
			if !valid {
				t.Fatal("expected pending order, one receipt and one review")
			}
			if err := inventory.TransitionOrder(ctx, tx, seedAtlas, seedChil, reservation, seedMulti, "confirmed"); !errors.Is(err, inventory.ErrStock) {
				t.Fatalf("confirmation: %v", err)
			}
			if status == "released" {
				// Model the stock returned by the expiry worker.
				_, err = tx.Exec(ctx, `UPDATE tezroq.stock_balances SET reserved=reserved-1 WHERE warehouse_id=$1 AND variant_id=$2`, warehouse, variant)
				check(err)
			}
			_, err = tx.Exec(ctx, "SET LOCAL ROLE tezroq_api")
			check(err)
			code, err := s.TransitionOrder(ctx, tx, seedMulti, "late-confirm", cart.Transition{OrderID: first, ExpectedVersion: 1, Status: "confirmed", Reason: "paid"}, cart.OrderFacts{Paid: 45000000, SlotAvailable: true})
			check(err)
			check(tx.QueryRow(ctx, `SELECT status='confirmed' AND stock_review_at IS NULL AND reservation_id<>$2 FROM tezroq.orders WHERE id=$1`, first, reservation).Scan(&valid))
			if code != 200 || !valid {
				t.Fatalf("late confirmation %d", code)
			}
		})
	}
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		for _, method := range []string{"bank", "cash"} {
			// Exercise the bank adapter without retaining a third receipt.
			if method == "bank" {
				if _, err := tx.Exec(ctx, "SAVEPOINT bank_test"); err != nil {
					return err
				}
			}
			m := payment.Manual{Amount: payment.Amount{Order: first, Currency: "UZS", Minor: 22_500_000}, Method: method, Reference: "receipt-image"}
			if _, err := rec.Record(ctx, tx, method, m); !errors.Is(err, payment.ErrInvalid) {
				return errors.New("unconfirmed payment accepted")
			}
			m.Confirmed = true
			id, err := rec.Record(ctx, tx, method, m)
			if err != nil {
				return err
			}
			again, err := rec.Record(ctx, tx, method, m)
			if err != nil {
				return err
			}
			if again != id {
				return errors.New("manual duplicate")
			}
			m.Minor++
			if _, err = rec.Record(ctx, tx, method, m); !errors.Is(err, payment.ErrConflict) {
				return errors.New("changed request accepted")
			}
			if method == "bank" {
				if _, err := tx.Exec(ctx, "ROLLBACK TO bank_test"); err != nil {
					return err
				}
			}
		}
		f := payment.Fake{Recorder: rec, Secret: make([]byte, 32)}
		e := payment.Event{Amount: payment.Amount{Order: first, Currency: "UZS", Minor: 22_500_000}, Merchant: seedChil, Transaction: "sandbox", Status: "succeeded"}
		if _, err := f.Callback(ctx, tx, e.Amount, e, nil); !errors.Is(err, payment.ErrInvalid) {
			return errors.New("unsigned callback accepted")
		}
		id, err := f.Callback(ctx, tx, e.Amount, e, f.Sign(e))
		if err != nil {
			return err
		}
		replay, err := f.Callback(ctx, tx, e.Amount, e, f.Sign(e))
		if err != nil {
			return err
		}
		e.Status = "pending"
		if _, err := f.Callback(ctx, tx, e.Amount, e, f.Sign(e)); !errors.Is(err, payment.ErrInvalid) {
			return errors.New("stale callback accepted after success")
		}
		if id != replay {
			return errors.New("duplicate callback")
		}
		return nil
	}))
	must(admin.QueryRow(ctx, `SELECT count(*)=2 AND sum(amount_minor)=45000000 AND
 (SELECT stock_review_at IS NULL FROM tezroq.orders WHERE id=$1) AND
 (SELECT count(*) FROM tezroq.outbox WHERE order_id=$1 AND kind='payment.recorded.v1')=2
 FROM tezroq.payments WHERE order_id=$1`, first).Scan(&ok))
	if !ok {
		t.Fatal("receipt or event mismatch")
	}
	var before, after string
	snapshot := func(dst *string) {
		must(admin.QueryRow(ctx, `SELECT row_to_json(i)::text FROM tezroq.order_items i JOIN tezroq.orders o ON o.id=i.order_id WHERE o.id=$1 AND o.source='manual' AND o.policy_version=$2 AND i.unit_price=45000000 AND i.gross-i.discount=45000000 AND i.variant_id=$3`, first, r.SettingsVersion, variant).Scan(dst))
	}
	snapshot(&before)
	_, err = admin.Exec(ctx, `UPDATE tezroq.products SET status='archived',name='changed',cost_minor=999 WHERE id=(SELECT product_id FROM tezroq.variants WHERE id=$1)`, variant)
	must(err)
	// Replay the original request after the price, field options and plan change.
	oldBook := s.Book
	s.Book = pricing.Book{variant: {Currency: "UZS", Unit: "pcs", Minor: 99, Extras: map[string]pricing.Extra{"new": {Minor: 10}}}}
	must(execOK(admin.Exec(ctx, "UPDATE tezroq.stores SET product_limit=0 WHERE id=$1", seedChil)))
	r.Contact = "fixture"
	replay, err := run()
	must(err)
	if replay != first {
		t.Fatal("changed catalog created another order")
	}
	s.Book = oldBook
	snapshot(&after)
	if before != after {
		t.Fatal("archive changed snapshot")
	}
	publish()
	edit := cart.AddressEdit{OrderID: first, ExpectedVersion: 1, Address: "new", Reason: "correction"}
	for _, tc := range []struct {
		key  string
		want int
	}{{"edit", 200}, {"edit", 200}, {"stale", 409}} {
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			got, err := s.EditAddress(ctx, tx, seedMulti, tc.key, edit)
			if err == nil && got != tc.want {
				t.Errorf("edit %s: got %d", tc.key, got)
			}
			return err
		}))
	}
	must(admin.QueryRow(ctx, `SELECT array_agg(address ORDER BY version)=ARRAY['old','new'] AND max(reason) FILTER(WHERE version=2)='correction' FROM tezroq.order_history WHERE order_id=$1`, first).Scan(&ok))
	if !ok {
		t.Fatal("incorrect revision history")
	}
	facts := cart.OrderFacts{SlotAvailable: true, Paid: 45_000_000, Fulfillment: "delivered"}
	// Roll back the cancellation so the same reserved order can exercise handover.
	rollback := errors.New("rollback cancellation fixture")
	t.Run("payment after cancellation", func(t *testing.T) {
		// Extra stock lets a second order reserve the same fixture variant; the
		// whole order rolls back, so only this counter needs restoring.
		const bump = `UPDATE tezroq.stock_balances SET on_hand=on_hand+$4 WHERE store_id=$1 AND variant_id=$2 AND warehouse_id=$3`
		must(execOK(admin.Exec(ctx, bump, seedChil, variant, warehouse, 1)))
		defer func() { must(execOK(admin.Exec(ctx, bump, seedChil, variant, warehouse, -1))) }()
		err := WithinTx(ctx, pool, func(tx pgx.Tx) error {
			fresh := r
			if err := store.Scope(ctx, tx, seedMulti, seedAtlas, seedChil); err != nil {
				return err
			}
			fresh.Slot = &inventory.SlotRequest{Units: 1}
			if err := tx.QueryRow(ctx, `INSERT INTO tezroq.calendar_slots(organization_id,store_id,starts_at,capacity) VALUES($1,$2,now()+interval '1 day',1) RETURNING id`, seedAtlas, seedChil).Scan(&fresh.Slot.ID); err != nil {
				return err
			}
			fresh.Media = nil
			order, err := s.Checkout(ctx, tx, seedMulti, "closed-order", fresh)
			if err != nil {
				return err
			}
			var linked bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.orders o JOIN tezroq.reservations r ON r.id=o.reservation_id WHERE o.id=$1 AND r.slot_id=$2)`, order, fresh.Slot.ID).Scan(&linked); err != nil {
				return err
			}
			if !linked {
				return errors.New("missing slot reservation")
			}
			partial := payment.Manual{Amount: payment.Amount{Order: order, Currency: "UZS", Minor: 1000}, Method: "cash", Reference: "partial", Confirmed: true}
			paid, err := rec.Record(ctx, tx, "partial", partial)
			if err != nil {
				return err
			}
			got, err := s.TransitionOrder(ctx, tx, seedMulti, "closed-cancel", cart.Transition{OrderID: order, ExpectedVersion: 1, Status: "cancelled", Reason: "customer request"}, cart.OrderFacts{Paid: 1000})
			if err != nil {
				return err
			}
			if got != 200 {
				t.Fatalf("cancellation: got %d", got)
			}
			if again, err := rec.Record(ctx, tx, "partial", partial); err != nil || again != paid {
				t.Errorf("replay after cancellation: id %q err %v", again, err)
			}
			late := partial
			late.Reference = "late"
			if _, err := rec.Record(ctx, tx, "late", late); !errors.Is(err, payment.ErrClosed) {
				t.Errorf("manual payment on cancelled order: %v", err)
			}
			f := payment.Fake{Recorder: rec, Secret: make([]byte, 32)}
			e := payment.Event{Amount: late.Amount, Merchant: seedChil, Transaction: "closed", Status: "succeeded"}
			if _, err := f.Callback(ctx, tx, e.Amount, e, f.Sign(e)); !errors.Is(err, payment.ErrClosed) {
				t.Errorf("callback on cancelled order: %v", err)
			}
			var n int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM tezroq.payments WHERE order_id=$1`, order).Scan(&n); err != nil {
				return err
			}
			if n != 1 {
				t.Errorf("cancelled order has %d payments, want 1", n)
			}
			return rollback
		})
		if !errors.Is(err, rollback) {
			t.Fatal(err)
		}
	})
	err = WithinTx(ctx, pool, func(tx pgx.Tx) error {
		got, err := s.TransitionOrder(ctx, tx, seedMulti, "cancel-paid", cart.Transition{OrderID: first, ExpectedVersion: 2, Status: "cancelled", Reason: "customer request"}, facts)
		if err != nil {
			return err
		}
		if got != 200 {
			return errors.New("cancellation rejected")
		}
		err = tx.QueryRow(ctx, `SELECT h.refund_required AND r.status='released' AND EXISTS(
 SELECT 1 FROM tezroq.stock_movements WHERE kind='release' AND request_key LIKE 'order/%' AND hand_delta=0 AND reserved_delta=-1)
 FROM tezroq.order_history h JOIN tezroq.orders o ON o.id=h.order_id JOIN tezroq.reservations r ON r.id=o.reservation_id
 WHERE h.order_id=$1 AND h.version=3`, first).Scan(&ok)
		if err != nil {
			return err
		}
		if !ok {
			return errors.New("missing cancellation compensation")
		}
		return rollback
	})
	if !errors.Is(err, rollback) {
		t.Fatalf("cancellation: %v", err)
	}
	step := func(key, status string, v int64, want int) {
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			e := cart.Transition{OrderID: first, ExpectedVersion: v, Status: status, Reason: "fixture"}
			if status == "" {
				e.Note = "internal"
				e.Assignee = seedMulti
			}
			got, err := s.TransitionOrder(ctx, tx, seedMulti, key, e, facts)
			if err == nil && got != want {
				t.Errorf("%s got %d want %d", key, got, want)
			}
			return err
		}))
	}
	step("skip", "ready", 2, 409)
	contact := func(assigned bool) {
		t.Helper()
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			c, e := s.AssignedContact(ctx, tx, seedMulti, first)
			if !assigned && errors.Is(e, pgx.ErrNoRows) {
				return nil
			}
			if e != nil {
				return e
			}
			if !assigned || c.Phone != "+998900000001" || c.Address != "new" {
				return errors.New("unexpected courier access")
			}
			return nil
		}))
	}
	contact(false)
	step("assign", "", 2, 200)
	contact(true)
	step("confirm", "confirmed", 3, 200)
	router := chi.NewRouter()
	router.Post("/{bot_ref}", webhook.Telegram(pool, "42", "fixture", nil, nil))
	// send posts a callback and checks the status and the callback answer text
	// ("" means no answer body).
	send := func(secret string, want int, text string, fresh ...bool) {
		t.Helper()
		r := httptest.NewRequest("POST", "/42", strings.NewReader(`{"update_id":7,"callback_query":{"id":"cb7","from":{"id":9},"data":"process:`+first+`:4"}}`))
		if len(fresh) > 0 {
			r = httptest.NewRequest("POST", "/42", strings.NewReader(`{"update_id":8,"callback_query":{"id":"cb8","from":{"id":9},"data":"process:`+first+`:5"}}`))
		}
		r.Header.Set("X-Telegram-Bot-Api-Secret-Token", secret)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("telegram got %d want %d", w.Code, want)
		}
		var got struct{ Method, Text string }
		if text == "" {
			if w.Body.Len() != 0 {
				t.Fatalf("telegram unexpected answer %s", w.Body)
			}
			return
		}
		if json.Unmarshal(w.Body.Bytes(), &got) != nil || got.Method != "answerCallbackQuery" || !strings.Contains(got.Text, text) {
			t.Fatalf("telegram answer %s want %q", w.Body, text)
		}
	}
	plain := func(body string, want int) {
		t.Helper()
		r := httptest.NewRequest("POST", "/42", strings.NewReader(body))
		r.Header.Set("X-Telegram-Bot-Api-Secret-Token", "fixture")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("telegram %s got %d want %d", body, w.Code, want)
		}
	}
	send("wrong", 401, "")
	plain(`{`, 400)
	plain(`{"update_id":5,"message":{"text":"/start"}}`, 200)
	plain(`{"update_id":6,"callback_query":{"id":"cb6","from":{"id":9},"data":"other"}}`, 200)
	send("fixture", 200, "ulanmagan")
	russian := httptest.NewRequest("POST", "/42", strings.NewReader(`{"update_id":7,"callback_query":{"id":"cb7","from":{"id":9,"language_code":"ru"},"data":"process:`+first+`:4"}}`))
	russian.Header.Set("X-Telegram-Bot-Api-Secret-Token", "fixture")
	answered := httptest.NewRecorder()
	router.ServeHTTP(answered, russian)
	if answered.Code != 200 || !strings.Contains(answered.Body.String(), "не привязан к вашему магазину") {
		t.Fatalf("telegram Russian answer %d %s", answered.Code, answered.Body)
	}
	var linked string
	must(admin.QueryRow(ctx, `INSERT INTO tezroq.users(email) VALUES('callback@example.invalid') RETURNING id`).Scan(&linked))
	_, err = admin.Exec(ctx, `INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES($1,$2,$3,'finance')`, seedAtlas, seedChil, linked)
	must(err)
	_, err = admin.Exec(ctx, `INSERT INTO tezroq.telegram_sellers VALUES(42,9,$1,$2,$3)`, seedAtlas, seedChil, linked)
	must(err)
	// Rejected callbacks roll back their receipt, so update 7 can apply later.
	send("fixture", 200, "ruxsat")
	_, err = admin.Exec(ctx, `UPDATE tezroq.memberships SET role='seller' WHERE user_id=$1`, linked)
	must(err)
	send("fixture", 200, "ruxsat")
	must(execOK(admin.Exec(ctx, `INSERT INTO tezroq.member_scopes SELECT organization_id,store_id,$1,branch_id FROM tezroq.warehouses WHERE id=$2`, linked, warehouse)))
	must(execOK(admin.Exec(ctx, `UPDATE tezroq.stores SET suspended_at=now(),suspended_reason='test' WHERE id=$1`, seedChil)))
	send("fixture", 200, "to‘xtatilgan")
	must(execOK(admin.Exec(ctx, `UPDATE tezroq.stores SET suspended_at=NULL,suspended_reason=NULL WHERE id=$1`, seedChil)))
	send("fixture", 200, "jarayonda")
	_, err = admin.Exec(ctx, `UPDATE tezroq.memberships SET blocked_at=now() WHERE user_id=$1`, linked)
	must(err)
	send("fixture", 200, "")
	send("fixture", 200, "ruxsat", true)
	must(admin.QueryRow(ctx, `SELECT count(*)=1 FROM tezroq.telegram_updates WHERE bot_id=42 AND update_id=7`).Scan(&ok))
	if !ok {
		t.Fatal("missing Telegram receipt")
	}
	step("ready", "ready", 5, 200)
	step("finish", "completed", 6, 200)
	step("finish", "completed", 6, 200)
	contact(false)
	step("again", "completed", 7, 409)
	step("cancel", "cancelled", 7, 409)
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.stock_movements WHERE kind='handover' AND request_key LIKE 'order/%' AND hand_delta=-1 AND reserved_delta=-1)=1
 AND (SELECT internal_note='internal' FROM tezroq.order_history WHERE order_id=$1 AND version=3)
 AND (SELECT previous_status='ready' AND status='completed' AND assignee=$2 AND address='new' FROM tezroq.order_history WHERE order_id=$1 AND version=7)`, first, seedMulti).Scan(&ok))
	if !ok {
		t.Fatal("incorrect handover or history")
	}

	var receipt, branch string
	must(admin.QueryRow(ctx, `SELECT p.id,o.branch_id FROM tezroq.payments p JOIN tezroq.orders o ON o.id=p.order_id WHERE p.order_id=$1 AND method='cash'`, first).Scan(&receipt, &branch))
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		refund := payment.Disbursement{Kind: "refund", Payment: receipt, Minor: 5_000_000, Source: "return", Reason: "partial"}
		for range 2 {
			if _, err := rec.Post(ctx, tx, refund); err != nil {
				return err
			}
		}
		refund.Source = "too much"
		refund.Minor = 22_500_000
		if _, err := rec.Post(ctx, tx, refund); !errors.Is(err, payment.ErrConflict) {
			return errors.New("over-refund accepted")
		}
		id, err := rec.Post(ctx, tx, payment.Disbursement{Kind: "expense", Branch: branch, Currency: "UZS", Register: "cash", Minor: 100, Source: "paper", Reason: "supplies"})
		if err != nil {
			return err
		}
		_, err = rec.Post(ctx, tx, payment.Disbursement{Kind: "reversal", Original: id, Source: "correct", Reason: "wrong register"})
		if err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT count(*)=12 AND sum(debit_minor)=sum(credit_minor)
 AND sum(debit_minor-credit_minor) FILTER(WHERE account IN ('cash','fake'))=40000000
 AND sum(credit_minor) FILTER(WHERE account='sales')=45000000
 AND sum(credit_minor-debit_minor) FILTER(WHERE account='advance')=0
 AND sum(debit_minor-credit_minor) FILTER(WHERE account='expense')=0
 FROM tezroq.journal_lines WHERE store_id=$1 AND currency='UZS'`, seedChil).Scan(&ok)
	}))
	if !ok {
		t.Fatal("expected balanced journal and net receipts of 400,000 UZS")
	}
	// A dashboard trend must match the same accounting facts as the KPI rows.
	t.Run("dashboard trend", func(t *testing.T) {
		digest := sha256.Sum256([]byte("trend-test"))
		must(execOK(admin.Exec(ctx, `INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email','multi@example.org',$2,$3)`, digest[:], seedAtlas, seedChil)))
		x := chi.NewRouter()
		store.Handler{DB: pool, Origin: origin}.Register(x)
		req := httptest.NewRequest("GET", "/api/v1/stores/"+seedChil+"/dashboard", nil)
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "trend-test"})
		w := httptest.NewRecorder()
		x.ServeHTTP(w, req)
		if w.Code != 200 {
			t.Fatalf("dashboard: %d %s", w.Code, w.Body)
		}
		var result struct {
			Trend []struct {
				Sales    string `json:"sales_minor"`
				Receipts string `json:"receipts_minor"`
				Orders   string `json:"orders"`
			} `json:"trend"`
			Items []struct {
				Kind  string
				Day   int
				Value string
			}
		}
		must(json.Unmarshal(w.Body.Bytes(), &result))
		if len(result.Trend) != 30 {
			t.Fatal("wrong number of trend days")
		}
		for day := range 2 {
			var sales, receipts, orders int64
			for _, row := range result.Items {
				if row.Day != day {
					continue
				}
				switch row.Kind {
				case "handover", "receipt":
					n, err := strconv.ParseInt(row.Value, 10, 64)
					must(err)
					if row.Kind == "handover" {
						sales += n
					} else {
						receipts += n
					}
				case "new":
					orders++
				}
			}
			p := result.Trend[day]
			if p.Sales != strconv.FormatInt(sales, 10) || p.Receipts != strconv.FormatInt(receipts, 10) || p.Orders != strconv.FormatInt(orders, 10) {
				t.Fatal("trend differs from dashboard facts", p)
			}
		}
	})
	// Move fixture events across Tashkent midnight without changing subsequent tests.
	txReport, err := admin.Begin(ctx)
	must(err)
	defer txReport.Rollback(ctx)
	for _, stmt := range []string{
		"UPDATE tezroq.stores SET time_zone='Asia/Tashkent',currency='UZS' WHERE id=$1",
		"UPDATE tezroq.payments SET created_at='2026-01-01 18:59:58Z' WHERE store_id=$1",
		"UPDATE tezroq.disbursements SET created_at='2026-01-01 19:00:01Z' WHERE store_id=$1",
		"UPDATE tezroq.order_items SET cost_minor=123 WHERE store_id=$1",
		"UPDATE tezroq.order_history SET created_at='2026-01-01 18:59:59Z' WHERE store_id=$1 AND status='completed'",
	} {
		_, err = txReport.Exec(ctx, stmt, seedChil)
		must(err)
	}
	checkDay := func(day, expected string) {
		t.Helper()
		must(txReport.QueryRow(ctx, "SELECT tezroq.daily_report($1,$2,$3::text::date) @> $4::jsonb", seedAtlas, seedChil, day, expected).Scan(&ok))
		if !ok {
			t.Fatal("unexpected report for", day)
		}
	}
	checkDay("2026-01-01", `{"sales_minor":"45000000","receipts_minor":"45000000","journal_warning":false}`)
	_, err = txReport.Exec(ctx, "UPDATE tezroq.order_history SET created_at='2026-01-01 19:00:00Z' WHERE order_id=$1 AND status='completed'", first)
	must(err)
	checkDay("2026-01-01", `{"sales_minor":"0","receipts_minor":"45000000","journal_warning":false}`)
	checkDay("2026-01-02", `{"sales_minor":"45000000","receipts_minor":"0","refunds_minor":"5000000","expenses_minor":"0","cost_minor":"123","cost_incomplete":false,"customers":[{"orders":1,"sales_minor":"45000000"}],"journal_warning":false}`)
	// The platform totals equal the store report on both sides of midnight, also after a repeated run.
	for _, day := range []string{"2026-01-01", "2026-01-02", "2026-01-02"} {
		_, err = txReport.Exec(ctx, "SELECT tezroq.refresh_store_day($1,$2,(now() AT TIME ZONE 'Asia/Tashkent')::date-$3::text::date)", seedAtlas, seedChil, day)
		must(err)
	}
	must(txReport.QueryRow(ctx, `SELECT count(*)=2 AND bool_and((d.sales_minor::text,d.receipts_minor::text,d.refunds_minor::text)
 =(r->>'sales_minor',r->>'receipts_minor',r->>'refunds_minor')) FROM tezroq.store_days d
 CROSS JOIN LATERAL tezroq.daily_report(d.organization_id,d.store_id,d.day) r
 WHERE d.store_id=$1 AND d.day IN ('2026-01-01','2026-01-02')`, seedChil).Scan(&ok))
	if !ok {
		t.Fatal("platform totals differ from the store report")
	}
	// The amounts in the old currency stay when the store changes its currency.
	_, err = txReport.Exec(ctx, "SELECT set_config('app.actor_id','',true)")
	must(err)
	_, err = txReport.Exec(ctx, "UPDATE tezroq.stores SET currency='USD' WHERE id=$1", seedChil)
	must(err)
	_, err = txReport.Exec(ctx, "SELECT tezroq.refresh_store_day($1,$2,(now() AT TIME ZONE 'Asia/Tashkent')::date-'2026-01-02'::date)", seedAtlas, seedChil)
	must(err)
	must(txReport.QueryRow(ctx, "SELECT sum(sales_minor)=45000000 AND bool_and(currency='UZS') FROM tezroq.store_days WHERE store_id=$1 AND day='2026-01-02'", seedChil).Scan(&ok))
	if !ok {
		t.Fatal("a currency change altered the old totals")
	}
	_, err = txReport.Exec(ctx, "UPDATE tezroq.stores SET currency='UZS' WHERE id=$1", seedChil)
	must(err)
	_, err = txReport.Exec(ctx, `INSERT INTO tezroq.sales_exports(organization_id,store_id,requester,business_day)
 SELECT $1,$2,id,'2026-01-02' FROM tezroq.users LIMIT 1`, seedAtlas, seedChil)
	must(err)
	must(txReport.QueryRow(ctx, "SELECT tezroq.prepare_export()").Scan(&ok))
	must(txReport.QueryRow(ctx, `SELECT strpos(csv,',2026-01-02,UZS,45000000,0,5000000,0')>0 FROM tezroq.sales_exports WHERE store_id=$1`, seedChil).Scan(&ok))
	if !ok {
		t.Fatal("export differs from midnight totals")
	}
	_, err = txReport.Exec(ctx, "UPDATE tezroq.order_history SET previous_status=NULL,created_at=now()-interval '1 day' WHERE order_id=$1 AND status='completed'", first)
	must(err)
	_, err = txReport.Exec(ctx, "SET LOCAL ROLE tezroq_worker")
	must(err)
	must(txReport.QueryRow(ctx, "SELECT EXISTS(SELECT FROM tezroq.report_alerts() WHERE shop_id=$1)", seedChil).Scan(&ok))
	if !ok {
		t.Fatal("missing journal alert")
	}
	must(txReport.Rollback(ctx))
	// T05: only 175,000 UZS remains on the cash receipt.
	stock := func() int64 {
		var n int64
		must(admin.QueryRow(ctx, `SELECT on_hand::bigint FROM tezroq.stock_balances WHERE warehouse_id=$1 AND variant_id=$2`, warehouse, variant).Scan(&n))
		return n
	}
	stockBefore := stock()
	type holdResult struct {
		d   payment.Disbursement
		err error
	}
	holds := make(chan holdResult, 2)
	for _, source := range []string{"hold-a", "hold-b"} {
		go func() {
			d := payment.Disbursement{Kind: "refund", Payment: receipt, Minor: 10_000_000, Source: source, Reason: "return"}
			err := WithinTx(ctx, pool, func(tx pgx.Tx) error {
				_, err := rec.ReserveRefund(ctx, tx, d)
				return err
			})
			holds <- holdResult{d, err}
		}()
	}
	a, b := <-holds, <-holds
	if a.err != nil {
		a, b = b, a
	}
	must(a.err)
	if !errors.Is(b.err, payment.ErrConflict) {
		t.Fatalf("expected competing hold conflict, got %v", b.err)
	}
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		if _, err := rec.Post(ctx, tx, b.d); !errors.Is(err, payment.ErrConflict) {
			return errors.New("pending hold ignored")
		}
		if _, err := rec.Post(ctx, tx, a.d); err != nil {
			return err
		}
		b.d.Minor = 7_500_000
		_, err := rec.Post(ctx, tx, b.d)
		return err
	}))
	if stock() != stockBefore {
		t.Fatal("refund changed inventory")
	}
	for range 2 {
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			return inventory.Apply(ctx, tx, seedMulti, seedAtlas, seedChil, "received/"+first, inventory.Movement{Kind: "return", Warehouse: warehouse, Variant: variant, Quantity: "1"})
		}))
	}
	if stock() != stockBefore+1 {
		t.Fatal("physical return must restock exactly once")
	}
	// The staff concurrency test leaves either fixture user as the sole owner.
	var ownerID string
	must(admin.QueryRow(ctx, "SELECT user_id FROM tezroq.memberships WHERE store_id=$1 AND role='owner' AND blocked_at IS NULL", seedChil).Scan(&ownerID))
	var target string
	must(admin.QueryRow(ctx, "DELETE FROM tezroq.customer_orders WHERE order_id=$1 RETURNING customer_id", first).Scan(&target))
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		for _, want := range []int{1, 0} {
			n, e := customer.Backfill(ctx, tx, ownerID, seedAtlas, seedChil)
			if e != nil {
				return e
			}
			if n != want {
				return errors.New("unexpected backfill count")
			}
		}
		var src string
		if e := tx.QueryRow(ctx, "SELECT customer_id FROM tezroq.customer_orders WHERE order_id=$1", first).Scan(&src); e != nil {
			return e
		}
		if src == target {
			return errors.New("matched by contact")
		}
		if _, e := customer.MergeHistory(ctx, tx, variant, seedAtlas, seedChil, "denied", src, target); e == nil {
			return errors.New("nonmember merged")
		}
		probe, e := tx.Begin(ctx)
		if e != nil {
			return e
		}
		_, e = probe.Exec(ctx, "SELECT tezroq.merge_customer_history($1,$2,$3,$4)", ownerID, "missing-actor", src, target)
		var denied *pgconn.PgError
		if !errors.As(e, &denied) || denied.Code != "42501" {
			return errors.New("merge without authenticated actor was not denied")
		}
		if e = probe.Rollback(ctx); e != nil {
			return e
		}
		if _, e := tx.Exec(ctx, "SELECT set_config('app.actor_id',$1,true)", ownerID); e != nil {
			return e
		}
		n, e := customer.MergeHistory(ctx, tx, ownerID, seedAtlas, seedChil, "merge-test", src, target)
		if e != nil {
			return e
		}
		if n != 1 {
			return errors.New("expected one moved order")
		}
		return nil
	}))
	must(admin.QueryRow(ctx, `SELECT count(*)=1 FROM tezroq.audit_log a JOIN tezroq.customer_orders h
 ON a.resource_id=h.customer_id AND a.store_id=h.store_id AND a.organization_id=h.organization_id
 WHERE h.order_id=$1 AND a.request_id='merge-test' AND a.actor_id=$2 AND h.customer_id=$3`, first, ownerID, target).Scan(&ok))
	if !ok {
		t.Fatal("missing audited merge")
	}
	// T02. Race independent orders for the one physically returned unit.
	// Assert the fixture before contention so a surplus cannot masquerade as
	// overselling (and missing stock cannot masquerade as safe rejection).
	must(admin.QueryRow(ctx, `SELECT on_hand-reserved=1 FROM tezroq.stock_balances WHERE variant_id=$1 AND warehouse_id=$2`, variant, warehouse).Scan(&ok))
	if !ok {
		t.Fatal("last-unit fixture must have exactly one available unit")
	}
	const attempts = 50
	start := make(chan struct{})
	outcomes := make(chan error, attempts)
	for i := range attempts {
		go func() {
			<-start
			outcomes <- WithinTx(ctx, pool, func(tx pgx.Tx) error {
				_, err := s.Checkout(ctx, tx, seedMulti, "last-"+strconv.Itoa(i), r)
				return err
			})
		}()
	}
	close(start)
	wins := 0
	for range attempts {
		if err := <-outcomes; err == nil {
			wins++
		} else if !errors.Is(err, inventory.ErrStock) {
			t.Errorf("unexpected checkout rejection: %v", err)
		}
	}
	must(admin.QueryRow(ctx, `SELECT on_hand=reserved AND reserved>=1
 AND (SELECT count(*) FROM tezroq.orders WHERE request_key LIKE 'last-%')=1
 FROM tezroq.stock_balances WHERE variant_id=$1 AND warehouse_id=$2`, variant, warehouse).Scan(&ok))
	if wins != 1 || !ok {
		t.Fatalf("last unit: wins=%d, balance and order count valid=%v", wins, ok)
	}

	t.Run("HTTP T03", func(t *testing.T) {
		digest := sha256.Sum256([]byte("cart-test"))
		must(execOK(admin.Exec(ctx, `INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email','multi@example.org',$2,$3)`, digest[:], seedAtlas, seedChil)))
		must(execOK(admin.Exec(ctx, "UPDATE tezroq.stock_balances SET on_hand=on_hand+1 WHERE warehouse_id=$1 AND variant_id=$2", warehouse, variant)))
		must(execOK(admin.Exec(ctx, `UPDATE tezroq.variants SET price_minor=36000000,extras='{"decor":{"Minor":9000000,"OncePerLine":true}}' WHERE id=$1`, variant)))
		must(execOK(admin.Exec(ctx, "UPDATE tezroq.products SET status='published',unit='pcs' WHERE id=(SELECT product_id FROM tezroq.variants WHERE id=$1)", variant)))
		router := chi.NewRouter()
		inventory.Register(router, store.Handler{DB: pool, Origin: origin})
		cart.Register(router, store.Handler{DB: pool, Origin: origin})
		payment.Register(router, store.Handler{DB: pool, Origin: origin}, payment.Sandbox{})
		session := "cart-test"
		call := func(method, path, key, body string) *httptest.ResponseRecorder {
			req := httptest.NewRequest(method, "/api/v1/stores/"+seedChil+"/"+path, strings.NewReader(body))
			req.AddCookie(&http.Cookie{Name: "__Host-session", Value: session})
			req.Header.Set("Origin", origin)
			req.Header.Set("Idempotency-Key", key)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			return w
		}
		if w := call("GET", "orders?limit=1", "", ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"next_cursor"`) || !strings.Contains(w.Body.String(), `"order_id"`) {
			t.Fatalf("order page status %d", w.Code)
		}
		data := map[string]any{"lines": []cart.ManualLine{{ID: "a", Item: pricing.Selection{VariantID: variant, Unit: "pcs", Quantity: "1", Extras: []string{"decor"}}}}, "warehouse": warehouse, "contact": "fixture"}
		encode := func() string { b, e := json.Marshal(data); must(e); return string(b) }
		data["shared"] = false
		must(execOK(admin.Exec(ctx, `UPDATE tezroq.products SET status='draft' WHERE id=(SELECT product_id FROM tezroq.variants WHERE id=$1)`, variant)))
		if w := call("POST", "carts", "", encode()); w.Code != 404 {
			t.Fatal("draft cart", w.Code)
		}
		publish()
		cartResponse := call("POST", "carts", "", encode())
		if cartResponse.Code != 201 {
			t.Fatalf("cart %d %s", cartResponse.Code, cartResponse.Body)
		}
		var saved map[string]any
		must(json.Unmarshal(cartResponse.Body.Bytes(), &saved))
		cartPath := "carts/" + saved["cart_id"].(string)
		if w := call("GET", cartPath, "", ""); w.Code != 200 {
			t.Fatalf("cart read %d", w.Code)
		}
		data["expected_version"] = 1
		if w := call("PUT", cartPath+"/items/a", "", encode()); w.Code != 200 {
			t.Fatalf("cart edit %d %s", w.Code, w.Body)
		}
		delete(data, "lines")
		data["expected_version"] = 2
		data["cart_id"] = saved["cart_id"]
		preview := call("POST", "checkout/preview", "", encode())
		if preview.Code != 200 {
			t.Fatalf("preview %d %s", preview.Code, preview.Body)
		}
		var quote map[string]any
		must(json.Unmarshal(preview.Body.Bytes(), &quote))
		for _, k := range []string{"pricing_revision", "settings_version"} {
			data[k] = quote[k]
		}
		body := encode()
		// Sequence increments survive rollback. Fail the first insert after body decoding.
		must(execOK(admin.Exec(ctx, `CREATE SEQUENCE tezroq.retry_once;
 CREATE FUNCTION tezroq.inject_deadlock() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
 BEGIN
 IF nextval('tezroq.retry_once')=1 THEN RAISE EXCEPTION 'test deadlock' USING ERRCODE='40P01'; END IF;
 RETURN NEW; END $$;
 CREATE TRIGGER deadlock BEFORE INSERT ON tezroq.orders FOR EACH ROW EXECUTE FUNCTION tezroq.inject_deadlock()`)))
		defer func() {
			must(execOK(admin.Exec(ctx, "DROP TRIGGER deadlock ON tezroq.orders; DROP FUNCTION tezroq.inject_deadlock(); DROP SEQUENCE tezroq.retry_once")))
		}()
		responses := make(chan *httptest.ResponseRecorder, 20)
		for range 20 {
			go func() { responses <- call("POST", "checkout", "http-sale", body) }()
		}
		var id string
		created := 0
		for range 20 {
			w := <-responses
			if w.Code == 201 {
				created++
			} else if w.Code != 200 {
				t.Fatalf("checkout %d %s", w.Code, w.Body)
			}
			var out map[string]string
			must(json.Unmarshal(w.Body.Bytes(), &out))
			if id == "" {
				id = out["order_id"]
			}
			if id == "" || id != out["order_id"] {
				t.Fatal("different orders")
			}
		}
		if created != 1 {
			t.Fatalf("created %d", created)
		}
		data["contact"] = "changed"
		if w := call("POST", "checkout", "http-sale", encode()); w.Code != 409 {
			t.Fatalf("reuse %d", w.Code)
		}
		path := "orders/" + id
		for _, c := range []struct {
			method, path, key, body string
			want                    int
		}{
			{"GET", "orders", "", "", 200}, {"GET", path, "", "", 200},
			{"PATCH", path + "/address", "edit-http", `{"address":"new","reason":"move","expected_version":99}`, 409},
			{"POST", path + "/transitions", "spoof", `{"expected_version":1,"status":"completed","reason":"test","paid":45000000}`, 422},
			{"POST", path + "/transitions", "confirm-http", `{"expected_version":1,"status":"confirmed","reason":"test"}`, 200},
			{"POST", path + "/transitions", "stale", `{"expected_version":1,"status":"processing","reason":"test"}`, 409},
			{"POST", path + "/transitions", "process-http", `{"expected_version":2,"status":"processing","reason":"test"}`, 200},
			{"POST", path + "/transitions", "ready-http", `{"expected_version":3,"status":"ready","reason":"test"}`, 200},
			{"POST", path + "/transitions", "unpaid-http", `{"expected_version":4,"status":"completed","reason":"test"}`, 409},
		} {
			if w := call(c.method, c.path, c.key, c.body); w.Code != c.want {
				t.Fatalf("%s %d %s", c.key, w.Code, w.Body)
			}
		}
		session = "customer-owner"
		ownerDigest := sha256.Sum256([]byte(session))
		must(execOK(admin.Exec(ctx, `INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) SELECT $1,'email',email,$2,$3 FROM tezroq.users WHERE id=$4`, ownerDigest[:], seedAtlas, seedChil, ownerID)))
		var buyer, foreign string
		must(admin.QueryRow(ctx, "SELECT customer_id FROM tezroq.customer_orders WHERE order_id=$1", id).Scan(&buyer))
		must(admin.QueryRow(ctx, "INSERT INTO tezroq.customers(organization_id,display_name,source) VALUES($1,'foreign','manual') RETURNING id", seedBahor).Scan(&foreign))
		profile := "customers/" + buyer
		check := func(method, path, body string, want int) string {
			t.Helper()
			w := call(method, path, "", body)
			if w.Code != want {
				t.Fatalf("%s got %d want %d", path, w.Code, want)
			}
			return w.Body.String()
		}
		check("GET", "customers/"+foreign, "", 404)
		check("GET", profile, "", 200)
		check("GET", profile+"/orders", "", 200)
		check("GET", "customers?q=fixture", "", 200)
		read := func(path string) map[string]any {
			t.Helper()
			var out map[string]any
			must(json.Unmarshal([]byte(check("GET", path, "", 200)), &out))
			return out
		}
		// The list finds the order by its number, and the counts follow the same search.
		found := read("orders?status=ready&q=%23" + id[len(id)-8:])
		if rows := found["orders"].([]any); len(rows) != 1 || found["counts"].(map[string]any)["ready"] != 1.0 || found["counts"].(map[string]any)["pending"] != 0.0 {
			t.Fatal(found)
		} else if row := rows[0].(map[string]any); row["order_id"] != id || row["customer_name"] == nil || row["item_name"] == nil || row["item_count"] != 1.0 || row["created_at"] == nil || row["payment"].(map[string]any)["status"] != "unpaid" {
			t.Fatal(row)
		}
		if rows := read("orders?status=pending&q=%23" + id[len(id)-8:])["orders"].([]any); len(rows) != 0 {
			t.Fatal(rows)
		}
		check("GET", "orders?status=wrong", "", 422)
		recent := read("orders?limit=100")["orders"].([]any)
		for i := 1; i < len(recent); i++ {
			if recent[i-1].(map[string]any)["created_at"].(string) < recent[i].(map[string]any)["created_at"].(string) && len(recent[i-1].(map[string]any)["created_at"].(string)) == len(recent[i].(map[string]any)["created_at"].(string)) {
				t.Fatal("the newest order is not first")
			}
		}
		detail := read(path)
		line := detail["lines"].([]any)[0].(map[string]any)
		if len(detail["history"].([]any)) != 4 || len(detail["receipts"].([]any)) != 0 || detail["customer_id"] != buyer || line["product_id"] == nil || line["image_url"] != "" || line["media_id"] != nil {
			t.Fatal(detail)
		}
		known := read("customers?limit=100")["items"].([]any)
		if !slices.ContainsFunc(known, func(x any) bool {
			row := x.(map[string]any)
			return row["id"] == buyer && row["orders_count"].(float64) >= 1 && row["last_order_at"] != nil
		}) {
			t.Fatal(known)
		}
		var reserved bool
		for _, x := range read("inventory/reservations?limit=100&status=confirmed&warehouse_id=" + warehouse)["items"].([]any) {
			row := x.(map[string]any)
			reserved = reserved || row["order_id"] == id && row["order_status"] == "ready" && row["variant_id"] == variant && row["product_name"] != "" && row["image_url"] == ""
		}
		if !reserved {
			t.Fatal("the reservation does not name its order")
		}
		check("GET", "customers?limit=101", "", 422)
		for i, grant := range []bool{false, true, false} {
			if i > 0 {
				check("POST", profile+"/consent", `{"granted":`+strconv.FormatBool(grant)+"}", 201)
			}
			if strings.Contains(check("GET", "customers/export", "", 200), buyer) != grant {
				t.Fatal("marketing consent ignored")
			}
		}
		session = "delivery-test"
		var courier string
		must(admin.QueryRow(ctx, `INSERT INTO tezroq.users(id,email) VALUES(gen_random_uuid(),'delivery-test@example.org') RETURNING id`).Scan(&courier))
		must(execOK(admin.Exec(ctx, `INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES($1,$2,$3,'courier')`, seedAtlas, seedChil, courier)))
		courierDigest := sha256.Sum256([]byte(session))
		must(execOK(admin.Exec(ctx, `INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email','delivery-test@example.org',$2,$3)`, courierDigest[:], seedAtlas, seedChil)))
		must(execOK(admin.Exec(ctx, "UPDATE tezroq.orders SET recipient_phone='+998900000002' WHERE id=$1", id)))
		destination := "deliveries/" + id + "/contact"
		check("GET", profile, "", 403)
		check("GET", destination, "", 404)
		must(execOK(admin.Exec(ctx, "UPDATE tezroq.order_history SET assignee=$1,address='test' WHERE order_id=$2 AND version=4", courier, id)))
		if !strings.Contains(check("GET", "deliveries", "", 200), id) || !strings.Contains(check("GET", destination, "", 200), "+998900000002") {
			t.Fatal("assigned destination missing")
		}
		check("GET", "deliveries?all=true", "", 403)
		session = "cart-test"
		if strings.Contains(check("GET", "deliveries", "", 200), id) || !strings.Contains(check("GET", "deliveries?all=true&limit=100", "", 200), "delivery-test@example.org") {
			t.Fatal("the store does not see its deliveries")
		}
		checkMoney := func(method, path, key, body string, want int) string {
			t.Helper()
			w := call(method, path, key, body)
			if w.Code != want {
				t.Fatalf("%s %s: %d %s", path, key, w.Code, w.Body)
			}
			if want != 201 {
				return ""
			}
			var out map[string]string
			must(json.Unmarshal(w.Body.Bytes(), &out))
			if out["id"] == "" {
				t.Fatal("missing id")
			}
			return out["id"]
		}
		cash := `{"amount_minor":"100","currency":"UZS","method":"cash","reference":"http-cash","confirmed":true}`
		checkMoney("POST", "orders/"+first+"/payments", "closed", cash, 409)
		checkMoney("POST", path+"/payments", "bad", "{}", 422)
		pid := checkMoney("POST", path+"/payments", "http-pay", cash, 201)
		if checkMoney("POST", path+"/payments", "http-pay", cash, 201) != pid {
			t.Fatal("duplicate payment")
		}
		refunds := "payments/" + pid + "/refunds"
		refund := `{"amount_minor":"100","currency":"UZS","reason":"return"}`
		checkMoney("POST", refunds+"/confirm", "missing-hold", refund, 409)
		checkMoney("POST", refunds, "over", strings.Replace(refund, "100", "101", 1), 409)
		checkMoney("POST", refunds, "cancel-me", refund, 201)
		checkMoney("POST", refunds+"/cancel", "cancel-me", refund, 201)
		checkMoney("POST", refunds+"/confirm", "cancel-me", refund, 409)
		checkMoney("POST", refunds, "expire-me", refund, 201)
		must(execOK(admin.Exec(ctx, `UPDATE tezroq.refund_holds SET created_at=now()-interval '16 minutes' WHERE payment_id=$1`, pid)))
		checkMoney("POST", refunds+"/confirm", "expire-me", refund, 409)
		checkMoney("POST", refunds, "http-refund", refund, 201)
		checkMoney("POST", refunds+"/confirm", "http-refund", refund, 201)
		exp := checkMoney("POST", "expenses", "http-exp", `{"branch_id":"`+branch+`","register":"cash","currency":"UZS","amount_minor":"5","reason":"paper"}`, 201)
		checkMoney("POST", "journal/"+exp+"/reversals", "http-undo", `{"reason":"duplicate"}`, 201)
		for _, path := range []string{"journal?limit=1", "inventory/movements?warehouse_id=" + warehouse + "&limit=1", "orders?limit=1"} {
			var prev string
			for i := 0; i < 2; i++ {
				query := path
				if prev != "" {
					query += "&cursor=" + url.QueryEscape(prev)
				}
				w := call("GET", query, "", "")
				var page struct {
					Next string `json:"next_cursor"`
				}
				if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || i == 0 && page.Next == "" || i > 0 && page.Next == prev {
					t.Fatalf("cursor did not advance on %s page %d, status %d", strings.Split(path, "?")[0], i, w.Code)
				}
				prev = page.Next
			}
		}

		for i, want := range []string{"reversal", "expense"} {
			var out struct{ Items []map[string]any }
			w := call("GET", "journal?order=desc&kind=expense,reversal&limit=2", "", "")
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &out) != nil || len(out.Items) != 2 || out.Items[i]["kind"] != want || out.Items[i]["reason"] == nil {
				t.Fatal(w.Code, w.Body)
			}
		}
		var receipts struct {
			Items []struct {
				OrderID string `json:"order_id"`
			}
			Numbers map[string]int64 `json:"order_numbers"`
		}
		if w := call("GET", "journal?kind=receipt", "", ""); w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &receipts) != nil || len(receipts.Items) == 0 {
			t.Fatal(w.Code, w.Body)
		}
		for _, item := range receipts.Items {
			if receipts.Numbers[item.OrderID] < 1001 {
				t.Fatalf("the journal has no number for the order %q: %v", item.OrderID, receipts.Numbers)
			}
		}
		checkMoney("GET", "journal?kind=wrong", "", "", 422)
		if w := call("GET", "inventory?all=true&stock=out&limit=100&warehouse_id="+warehouse, "", ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"image_url"`) {
			t.Fatal(w.Code, w.Body)
		}
		checkMoney("GET", "inventory?all=true&stock=wrong&warehouse_id="+warehouse, "", "", 422)

		sandbox := payment.Sandbox{Fake: payment.Fake{Recorder: rec, Secret: make([]byte, 32)}, Expected: payment.Amount{Order: id, Currency: "UZS", Minor: 10}}
		callbacks := chi.NewRouter()
		payment.Register(callbacks, store.Handler{DB: pool}, sandbox)
		event := payment.Event{Amount: sandbox.Expected, Merchant: seedChil, Transaction: "http-event", Status: "succeeded"}
		for range 2 {
			req := httptest.NewRequest("POST", "/api/v1/webhooks/payments/sandbox/"+seedChil, strings.NewReader(`{"order_id":"`+id+`","amount_minor":"10","currency":"UZS","transaction":"http-event","status":"succeeded"}`))
			req.Header.Set("X-Signature", hex.EncodeToString(sandbox.Sign(event)))
			w := httptest.NewRecorder()
			callbacks.ServeHTTP(w, req)
			if w.Code != 200 {
				t.Fatal(w.Code, w.Body)
			}
		}

		checkMoney("POST", path+"/payments", "repay", strings.ReplaceAll(strings.Replace(cash, "100", "44999990", 1), "http-cash", "repay"), 201)
		if w := call("GET", path, "", ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"paid_minor":"45000000"`) {
			t.Fatal("expected the paid amount without refunds", w.Code, w.Body)
		}
		if w := call("POST", path+"/transitions", "finish-http", `{"expected_version":4,"status":"completed","reason":"paid"}`); w.Code != 200 {
			t.Fatal(w.Code, w.Body)
		}
		stockPath := "inventory/movements"
		checkMoney("GET", "inventory?warehouse_id=e0000000-0000-4000-8000-000000000002", "", "", 404)
		receiptBody := `{"kind":"receipt","warehouse_id":"` + warehouse + `","variant_id":"` + variant + `","quantity":"1"}`
		for range 2 {
			if w := call("POST", stockPath, "stock-one", receiptBody); w.Code != 201 || !strings.Contains(w.Body.String(), variant) {
				t.Fatalf("receipt %d %s", w.Code, w.Body)
			}
		}
		checkMoney("POST", stockPath, "stock-one", strings.Replace(receiptBody, `"1"`, `"2"`, 1), 409)
		checkMoney("POST", stockPath, "", receiptBody, 422)
		for _, suffix := range []string{"", "/movements", "/reservations", "/stock-reviews"} {
			w := call("GET", "inventory"+suffix+"?warehouse_id="+warehouse, "", "")
			if w.Code != 200 || !strings.Contains(w.Body.String(), "next_cursor") {
				t.Fatalf("inventory %s %d %s", suffix, w.Code, w.Body)
			}
		}
		var product string
		must(admin.QueryRow(ctx, "SELECT product_id::text FROM tezroq.variants WHERE id=$1", variant).Scan(&product))
		byProduct := "inventory?warehouse_id=" + warehouse + "&product_id="
		if w := call("GET", byProduct+product, "", ""); w.Code != 200 || !strings.Contains(w.Body.String(), variant) {
			t.Fatalf("stock of a product %d %s", w.Code, w.Body)
		}
		if w := call("GET", byProduct+"e0000000-0000-4000-8000-000000000002", "", ""); w.Code != 200 || strings.Contains(w.Body.String(), "variant_id") {
			t.Fatalf("stock of another product %d %s", w.Code, w.Body)
		}
		checkMoney("GET", byProduct+"wrong", "", "", 422)
		page := func(path string) (items []map[string]any, next string) {
			t.Helper()
			w := call("GET", path, "", "")
			var out struct {
				Items []map[string]any `json:"items"`
				Next  string           `json:"next_cursor"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 200 {
				t.Fatalf("%s: %d %s", path, w.Code, w.Body)
			}
			return out.Items, out.Next
		}
		// The full list has the variants without stock, and its cursor visits each one once.
		var unstocked, name, sku string
		var all int
		must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.variants v JOIN tezroq.products p ON p.id=v.product_id
 LEFT JOIN tezroq.stock_balances b ON b.variant_id=v.id AND b.warehouse_id=$2 WHERE v.store_id=$1 AND (p.status<>'archived' OR b.on_hand>0)`, seedChil, warehouse).Scan(&all))
		must(admin.QueryRow(ctx, `INSERT INTO tezroq.variants(organization_id,store_id,product_id,sku,combination)
 SELECT organization_id,store_id,product_id,'NEW-Stock',ARRAY['size','fresh'] FROM tezroq.variants WHERE id=$1 RETURNING id::text`, variant).Scan(&unstocked))
		must(admin.QueryRow(ctx, "SELECT p.name,v.sku FROM tezroq.variants v JOIN tezroq.products p ON p.id=v.product_id WHERE v.id=$1", unstocked).Scan(&name, &sku))
		seen, cursor := map[string]map[string]any{}, ""
		for {
			items, next := page("inventory?all=true&limit=2&warehouse_id=" + warehouse + "&cursor=" + url.QueryEscape(cursor))
			for _, item := range items {
				id := item["variant_id"].(string)
				if seen[id] != nil {
					t.Fatalf("repeated %s", id)
				}
				seen[id] = item
			}
			if cursor = next; next == "" {
				break
			}
		}
		if len(seen) != all+1 || seen[unstocked]["on_hand"] != "0" || seen[unstocked]["product_name"] != name || seen[unstocked]["sku"] != sku || seen[variant]["on_hand"] == "0" {
			t.Fatalf("full stock list: %d of %d, %v, %v", len(seen), all+1, seen[unstocked], seen[variant])
		}
		for query, want := range map[string]int{"&q=new-stock": 1, "&q=nothing-here": 0, "&q=new-stock&product_id=" + product: 1, "&q=new-stock&product_id=e0000000-0000-4000-8000-000000000002": 0} {
			if items, _ := page("inventory?all=true&warehouse_id=" + warehouse + query); len(items) != want {
				t.Fatalf("%s: %v", query, items)
			}
		}
		if w := call("POST", stockPath, "stock-first", strings.Replace(receiptBody, variant, unstocked, 1)); w.Code != 201 {
			t.Fatalf("first receipt %d %s", w.Code, w.Body)
		}
		if w := call("POST", stockPath, "stock-second", strings.Replace(strings.Replace(receiptBody, variant, unstocked, 1), `"1"`, `"3"`, 1)); w.Code != 201 {
			t.Fatalf("second receipt %d %s", w.Code, w.Body)
		}
		// The history of one variant can start with the newest movement.
		history := "inventory/movements?limit=1&order=desc&warehouse_id=" + warehouse + "&variant_id=" + unstocked
		newest, cursor := page(history)
		oldest, end := page(history + "&cursor=" + url.QueryEscape(cursor))
		if len(newest) != 1 || len(oldest) != 1 || end != "" || newest[0]["hand_delta"] != "3.000000" || oldest[0]["hand_delta"] != "1.000000" {
			t.Fatalf("history %v %v %q", newest, oldest, end)
		}
		checkMoney("GET", history+"x", "", "", 422)
		var total string
		must(admin.QueryRow(ctx, "SELECT (reserved+1)::text FROM tezroq.stock_balances WHERE warehouse_id=$1 AND variant_id=$2", warehouse, variant).Scan(&total))
		countBody := strings.Replace(strings.Replace(receiptBody, "receipt", "count", 1), `"1"`, `"`+total+`"`, 1)
		if w := call("POST", stockPath, "stock-count", countBody); w.Code != 201 {
			t.Fatalf("count %d", w.Code)
		}
		results := make(chan int, 12)
		for i := range 12 {
			go func() {
				body := receiptBody
				if i%2 == 0 {
					body = strings.Replace(body, "receipt", "issue", 1)
				}
				results <- call("POST", stockPath, "stock-race-"+strconv.Itoa(i), body).Code
			}()
		}
		for range 12 {
			if code := <-results; code != 201 && code != 409 {
				t.Errorf("stock race %d", code)
			}
		}
		var valid bool
		must(admin.QueryRow(ctx, `SELECT on_hand>=reserved AND reserved>=0 AND (SELECT count(*) FROM tezroq.stock_movements WHERE request_key='stock-one')=1 FROM tezroq.stock_balances WHERE warehouse_id=$1 AND variant_id=$2`, warehouse, variant).Scan(&valid))
		if !valid {
			t.Fatal("stock invariant or receipt replay")
		}
		session = "keeper-test"
		keeper := sha256.Sum256([]byte(session))
		must(execOK(admin.Exec(ctx, `INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email','chilonzor-warehouse@example.org',$2,$3)`, keeper[:], seedAtlas, seedChil)))
		checkMoney("POST", stockPath, "stock-one", receiptBody, 403)
		checkMoney("GET", "inventory?warehouse_id="+warehouse, "", "", 403)
		session = "unknown"
		checkMoney("GET", "inventory?warehouse_id="+warehouse, "", "", 401)
		session = "payment-seller"
		sellerDigest := sha256.Sum256([]byte(session))
		must(execOK(admin.Exec(ctx, `INSERT INTO tezroq.users(email) VALUES('payment-seller@example.invalid')`)))
		must(execOK(admin.Exec(ctx, `INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) SELECT $1,$2,id,'seller' FROM tezroq.users WHERE email='payment-seller@example.invalid'`, seedAtlas, seedChil)))
		must(execOK(admin.Exec(ctx, `INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email','payment-seller@example.invalid',$2,$3)`, sellerDigest[:], seedAtlas, seedChil)))
		checkMoney("GET", cartPath, "", "", 404)
		checkMoney("GET", "journal", "", "", 403)
		checkMoney("POST", path+"/payments", "http-pay", cash, 403)

	})
}
func execOK(_ pgconn.CommandTag, err error) error { return err }

type queryCount struct {
	calls int
	batch pgx.TraceQueryStartData
}

func (c *queryCount) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	c.calls++
	if strings.HasPrefix(d.SQL, "WITH input AS MATERIALIZED") {
		c.batch = d
		c.batch.Args = append([]any(nil), d.Args...)
	}
	return ctx
}
func (*queryCount) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}
