package database

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
	"github.com/khafiy-labs/tezroq-app/internal/industries"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// checkClothing runs the clothing scenario of core.md §8.A end to end on a
// new store opened from the clothing template: one black M shirt for
// 249 000 so‘m, two buyers check out at once, the unpaid hold expires after
// 15 minutes on a controlled clock, and the second buyer buys and picks up.
func checkClothing(t *testing.T, dsn string) {
	const (
		org       = "10000000-0000-4000-8000-0000000000c1"
		shop      = "20000000-0000-4000-8000-0000000000c1"
		branch    = "d0000000-0000-4000-8000-0000000000c1"
		warehouse = "e0000000-0000-4000-8000-0000000000c1"
		owner     = "30000000-0000-4000-8000-0000000000c1"
		price     = 24_900_000
	)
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
	exec := func(sql string, args ...any) {
		t.Helper()
		_, err := admin.Exec(ctx, sql, args...)
		must(err)
	}
	u, err := url.Parse(dsn)
	must(err)
	u.User = url.User(API)
	pool, err := Open(ctx, u.String(), API, "2", 2*time.Second)
	must(err)
	defer pool.Close()
	u.User = url.User(Worker)
	worker, err := Open(ctx, u.String(), Worker, "1", 2*time.Second)
	must(err)
	defer worker.Close()
	in := func(fn func(tx pgx.Tx) error) error { return WithinTx(ctx, pool, fn) }

	// A new store with only its owner and default warehouse.
	exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,'clothing@example.org')`, owner)
	exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,'Kiyim')`, org)
	exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,'Kiyim','kiyim')`, org, shop)
	exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, org, shop, branch)
	exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, org, shop, branch, warehouse)
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')`, org, shop, owner)
	h := sha256.Sum256([]byte("clothing-owner"))
	exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email','clothing@example.org',$2,$3)`, h[:], org, shop)

	// The store is configured from the clothing template through the settings API.
	template, err := industries.New("clothing", 1, warehouse, time.Now())
	must(err)
	body, err := json.Marshal(template.Settings)
	must(err)
	router := chi.NewRouter()
	store.Handler{DB: pool, Origin: "https://example.org"}.Register(router)
	r := httptest.NewRequest("PATCH", "/api/v1/stores/"+shop+"/settings", strings.NewReader(string(body)))
	r.Header.Set("Origin", "https://example.org")
	r.AddCookie(&http.Cookie{Name: "__Host-session", Value: "clothing-owner"})
	w := httptest.NewRecorder()
	router.ServeHTTP(w, r)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"ttl":900`) {
		t.Fatalf("clothing template: %d %s", w.Code, w.Body)
	}

	var variant string
	demo := template.Demo
	must(in(func(tx pgx.Tx) error {
		wr, err := catalog.Open(ctx, tx, owner, org, shop)
		if err != nil {
			return err
		}
		category, err := wr.Category(ctx, "Ko‘ylaklar", nil)
		if err != nil {
			return err
		}
		options := map[string]string{}
		for axis, values := range template.Modules["variants"] {
			options[axis] = values.([]string)[0]
		}
		product, err := wr.Create(ctx, catalog.Product{Category: category, Name: demo.Product, Unit: "pcs", Variants: []catalog.Variant{{SKU: demo.SKU, Options: options}}})
		if err != nil {
			return err
		}
		if err = wr.Transition(ctx, product, "published"); err != nil {
			return err
		}
		if err = tx.QueryRow(ctx, `SELECT id::text FROM tezroq.variants WHERE product_id=$1`, product).Scan(&variant); err != nil {
			return err
		}
		return inventory.Apply(ctx, tx, owner, org, shop, "clothing-receipt", inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: variant, Quantity: "1"})
	}))

	svc := cart.Service{Scope: cart.Scope{OrganizationID: org, StoreID: shop, Currency: "UZS"}, Book: pricing.Book{variant: {Currency: "UZS", Unit: "pcs", Minor: price}}}
	checkout := func(key, contact string) (string, error) {
		c, err := svc.New()
		if err != nil {
			return "", err
		}
		if err = svc.Put(&c, "shirt", pricing.Selection{VariantID: variant, Quantity: "1", Unit: "pcs"}); err != nil {
			return "", err
		}
		d, err := svc.Buyer(c)
		if err != nil {
			return "", err
		}
		req := cart.CheckoutRequest{Draft: d, Warehouse: warehouse, Contact: contact, PricingRevision: d.Estimate.Version, SettingsVersion: 1}
		var id string
		err = in(func(tx pgx.Tx) (e error) {
			id, e = svc.Checkout(ctx, tx, owner, key, req)
			return
		})
		return id, err
	}
	// Two buyers check out the last shirt at the same time.
	ids := make([]string, 2)
	errs := make([]error, 2)
	var wg sync.WaitGroup
	for i, contact := range []string{"+998901000001", "+998901000002"} {
		wg.Add(1)
		go func() { defer wg.Done(); ids[i], errs[i] = checkout("buyer-"+contact, contact) }()
	}
	wg.Wait()
	first, firstErr, secondContact := ids[0], errs[1], "+998901000002"
	if errs[0] != nil {
		first, firstErr, secondContact = ids[1], errs[0], "+998901000001"
	}
	if first == "" || !errors.Is(firstErr, inventory.ErrStock) {
		t.Fatalf("one buyer must hold the shirt and the other see a stock error: %v %v", ids, errs)
	}
	balance := func() (onHand, reserved string) {
		must(admin.QueryRow(ctx, `SELECT trim_scale(on_hand)::text,trim_scale(reserved)::text FROM tezroq.stock_balances WHERE store_id=$1 AND variant_id=$2`, shop, variant).Scan(&onHand, &reserved))
		return
	}
	if hand, held := balance(); hand != "1" || held != "1" {
		t.Fatalf("after checkout: on hand %s, reserved %s", hand, held)
	}

	// The controlled clock moves every hold of this store back in time.
	advance := func(d time.Duration) {
		exec(`UPDATE tezroq.reservations SET expires_at=expires_at-make_interval(secs=>$2) WHERE store_id=$1`, shop, d.Seconds())
		must(inventory.Sweep(ctx, worker))
	}
	advance(14 * time.Minute)
	if _, held := balance(); held != "1" {
		t.Fatal("the hold expired before 15 minutes")
	}
	advance(time.Minute)
	if _, held := balance(); held != "0" {
		t.Fatal("the unpaid hold must expire after 15 minutes")
	}
	orderSvc := cart.Service{Scope: svc.Scope}
	move := func(order, key, status string, version int64, facts cart.OrderFacts) {
		t.Helper()
		must(in(func(tx pgx.Tx) error {
			got, err := orderSvc.TransitionOrder(ctx, tx, owner, key, cart.Transition{OrderID: order, ExpectedVersion: version, Status: status, Reason: "fixture"}, facts)
			if err == nil && got != 200 {
				t.Errorf("%s got %d", key, got)
			}
			return err
		}))
	}
	move(first, "first-cancel", "cancelled", 1, cart.OrderFacts{})

	// The second buyer now buys, pays and picks the shirt up.
	second, err := checkout("buyer-"+secondContact+"-again", secondContact)
	must(err)
	rec := payment.Recorder{Organization: org, Store: shop, Actor: owner}
	must(in(func(tx pgx.Tx) error {
		_, err := rec.Record(ctx, tx, "shirt-cash", payment.Manual{Amount: payment.Amount{Order: second, Currency: "UZS", Minor: price}, Method: "cash", Reference: "KASSA-1", Confirmed: true})
		return err
	}))
	paid := cart.OrderFacts{Paid: price, SlotAvailable: true, Fulfillment: "picked_up"}
	move(second, "second-confirm", "confirmed", 1, paid)
	move(second, "second-processing", "processing", 2, paid)
	move(second, "second-ready", "ready", 3, paid)
	move(second, "second-finish", "completed", 4, paid)

	if hand, held := balance(); hand != "0" || held != "0" {
		t.Fatalf("final stock: on hand %s, reserved %s", hand, held)
	}
	var ok bool
	must(admin.QueryRow(ctx, `SELECT (SELECT status FROM tezroq.orders WHERE id=$1)='cancelled'
 AND (SELECT status FROM tezroq.orders WHERE id=$2)='completed'
 AND (SELECT sum(amount_minor) FROM tezroq.payments p JOIN tezroq.orders o ON o.id=p.order_id WHERE o.store_id=$3)=$4
 AND NOT EXISTS(SELECT FROM tezroq.payments WHERE order_id=$1)`, first, second, shop, price).Scan(&ok))
	if !ok {
		t.Fatal("expected a cancelled first order, a completed second order and 249 000 so‘m received")
	}
}
