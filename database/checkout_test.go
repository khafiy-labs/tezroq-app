package database

import (
	"errors"
	"net/url"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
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
	pool, err := Open(ctx, u.String(), API, "1", 2*time.Second)
	must(err)
	defer pool.Close()
	var variant, warehouse string
	must(admin.QueryRow(ctx, `SELECT variant_id,warehouse_id FROM tezroq.stock_balances WHERE store_id=$1 AND on_hand>reserved LIMIT 1`, seedChil).Scan(&variant, &warehouse))
	s := cart.Service{Scope: cart.Scope{OrganizationID: seedAtlas, StoreID: seedChil, Currency: "UZS"}, Book: pricing.Book{variant: {Currency: "UZS", Unit: "pcs", Minor: 200}}}
	d, err := s.Manual([]cart.ManualLine{{ID: "a", Item: pricing.Selection{VariantID: variant, Quantity: "1", Unit: "pcs"}}})
	must(err)
	r := cart.CheckoutRequest{Draft: d, Warehouse: warehouse, Contact: "fixture", PricingRevision: d.Estimate.Version}
	must(admin.QueryRow(ctx, "SELECT coalesce(max(version),0) FROM tezroq.settings_versions WHERE store_id=$1", seedChil).Scan(&r.SettingsVersion))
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
	r.Contact = "changed"
	if _, err = run(); !errors.Is(err, cart.ErrConflict) {
		t.Fatalf("expected conflict: %v", err)
	}
	var ok bool
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.orders WHERE total=200)=1
 AND (SELECT count(*) FROM tezroq.order_history WHERE order_id=$1)=1
 AND (SELECT count(*) FROM tezroq.outbox WHERE order_id=$1)=1
 AND (SELECT count(*) FROM tezroq.stock_movements WHERE request_key LIKE 'checkout/%')=1`, first).Scan(&ok))
	if !ok {
		t.Fatal("expected one checkout and no partial writes")
	}
}
