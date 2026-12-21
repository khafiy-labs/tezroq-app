package database

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"github.com/khafiy-labs/tezroq-app/internal/modules/quote"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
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

func checkConfectionery(t *testing.T, dsn string) {
	const (
		org       = "10000000-0000-4000-8000-0000000000c2"
		shop      = "20000000-0000-4000-8000-0000000000c2"
		branch    = "d0000000-0000-4000-8000-0000000000c2"
		warehouse = "e0000000-0000-4000-8000-0000000000c2"
		owner     = "30000000-0000-4000-8000-0000000000c2"
		advance   = 22_500_000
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
	in := func(fn func(tx pgx.Tx) error) error { return WithinTx(ctx, pool, fn) }

	// A new store with only its owner and default warehouse.
	exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,'confectionery@example.org')`, owner)
	exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,'Tort')`, org)
	exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,'Tort','tort')`, org, shop)
	exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, org, shop, branch)
	exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, org, shop, branch, warehouse)
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')`, org, shop, owner)
	h := sha256.Sum256([]byte("confectionery-owner"))
	exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email','confectionery@example.org',$2,$3)`, h[:], org, shop)

	// The store is configured from the confectionery template through the settings API.
	template, err := industries.New("confectionery", 1, warehouse, time.Now())
	must(err)
	body, err := json.Marshal(template.Settings)
	must(err)
	router := chi.NewRouter()
	store.Handler{DB: pool, Origin: "https://example.org"}.Register(router)
	r := httptest.NewRequest("PATCH", "/api/v1/stores/"+shop+"/settings", strings.NewReader(string(body)))
	r.Header.Set("Origin", "https://example.org")
	r.AddCookie(&http.Cookie{Name: "__Host-session", Value: "confectionery-owner"})
	w := httptest.NewRecorder()
	router.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatalf("confectionery template: %d %s", w.Code, w.Body)
	}

	var config struct{ Prepayments map[string]store.Prepayment }
	must(json.Unmarshal(w.Body.Bytes(), &config))
	for _, key := range []string{"template", "effective"} {
		if p := config.Prepayments[key].Percent; p == nil || *p != 50 {
			t.Fatalf("missing %s policy", key)
		}
	}
	var variant string
	demo := template.Demo
	must(in(func(tx pgx.Tx) error {
		wr, err := catalog.Open(ctx, tx, owner, org, shop)
		if err != nil {
			return err
		}
		category, err := wr.Category(ctx, "Tortlar", nil)
		if err != nil {
			return err
		}
		product, err := wr.Create(ctx, catalog.Product{Category: category, Name: demo.Product, Unit: demo.Unit, Variants: []catalog.Variant{{SKU: demo.SKU}}})
		if err != nil {
			return err
		}
		if err = wr.Transition(ctx, product, "published"); err != nil {
			return err
		}
		if err = tx.QueryRow(ctx, `SELECT id::text FROM tezroq.variants WHERE product_id=$1`, product).Scan(&variant); err != nil {
			return err
		}
		return inventory.Apply(ctx, tx, owner, org, shop, "confectionery-receipt", inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: variant, Quantity: "12"})
	}))

	var slot, image string
	must(admin.QueryRow(ctx, `INSERT INTO tezroq.calendar_slots(organization_id,store_id,starts_at,capacity) VALUES($1,$2,$3,$4) RETURNING id`, org, shop, template.Modules["scheduled"]["slot"], demo.Capacity).Scan(&slot))
	must(admin.QueryRow(ctx, `INSERT INTO tezroq.media(organization_id,store_id,owner_id,mime,expires_at) VALUES($1,$2,$3,'image/png',now()+interval '1 hour') RETURNING id`, org, shop, owner).Scan(&image))

	must(in(func(tx pgx.Tx) error {
		_, err := inventory.ReserveScheduledOrder(ctx, tx, owner, org, shop, []inventory.ReservationLine{{Key: "prior", Warehouse: warehouse, Variant: variant, Quantity: strconv.Itoa(demo.Booked)}}, inventory.SlotRequest{ID: slot, Units: int64(demo.Booked)})
		return err
	}))
	svc := cart.Service{AdvanceBPS: 5000, Scope: cart.Scope{OrganizationID: org, StoreID: shop, Currency: "UZS"}, Book: pricing.Book{variant: {Currency: "UZS", Unit: demo.Unit, Minor: demo.UnitMinor, Extras: map[string]pricing.Extra{"decor": {Minor: demo.DecorationMinor, OncePerLine: true}, demo.Inscription: {}}}}}
	checkout := func(key string, kg int) (string, error) {
		c, err := svc.New()
		must(err)
		must(svc.Put(&c, "cake", pricing.Selection{VariantID: variant, Quantity: strconv.Itoa(kg), Unit: demo.Unit, Extras: []string{"decor", demo.Inscription}}))
		d, err := svc.Buyer(c)
		must(err)
		req := cart.CheckoutRequest{Draft: d, Warehouse: warehouse, Contact: "+998901000003", PricingRevision: d.Estimate.Version, SettingsVersion: 1, Media: []string{image}, Slot: &inventory.SlotRequest{ID: slot, Units: int64(kg)}}
		var id string
		err = in(func(tx pgx.Tx) error { var e error; id, e = svc.Checkout(ctx, tx, owner, key, req); return e })
		return id, err
	}
	order, err := checkout("cake", demo.Quantity)
	must(err)
	check := func(status string) {
		t.Helper()
		var ok bool
		must(admin.QueryRow(ctx, `SELECT o.total=45000000 AND o.required_advance=22500000 AND o.media_ids=ARRAY[$2::uuid]
 AND i.quantity=2 AND i.unit='kg' AND $3=ANY(i.selected_fields)
 AND r.status=$4 AND r.slot_units=2 AND s.capacity=10
 AND (SELECT sum(slot_units) FROM tezroq.reservations WHERE slot_id=s.id)=10
 FROM tezroq.orders o JOIN tezroq.order_items i ON i.order_id=o.id
 JOIN tezroq.reservations r ON r.id=o.reservation_id JOIN tezroq.calendar_slots s ON s.id=r.slot_id
 WHERE o.id=$1 AND s.id=$5`, order, image, demo.Inscription, status, slot).Scan(&ok))
		if !ok {
			t.Fatalf("invalid order or slot, expected %s", status)
		}
	}
	check("active")
	move := func(status string, v int64, want int) {
		t.Helper()
		must(in(func(tx pgx.Tx) error {
			if err := store.Scope(ctx, tx, owner, org, shop); err != nil {
				return err
			}
			facts := cart.OrderFacts{SlotAvailable: true, Fulfillment: "picked_up"}
			if err := tx.QueryRow(ctx, `SELECT required_advance,coalesce((SELECT sum(amount_minor) FROM tezroq.payments WHERE order_id=$1),0)::bigint FROM tezroq.orders WHERE id=$1`, order).Scan(&facts.RequiredAdvance, &facts.Paid); err != nil {
				return err
			}
			code, err := svc.TransitionOrder(ctx, tx, owner, status, cart.Transition{OrderID: order, ExpectedVersion: v, Status: status, Reason: "fixture"}, facts)
			if err == nil && code != want {
				t.Errorf("%s got %d want %d", status, code, want)
			}
			return err
		}))
	}
	pay := func(key string) {
		rec := payment.Recorder{Organization: org, Store: shop, Actor: owner}
		must(in(func(tx pgx.Tx) error {
			_, err := rec.Record(ctx, tx, key, payment.Manual{Amount: payment.Amount{Order: order, Currency: "UZS", Minor: advance}, Method: "cash", Reference: key, Confirmed: true})
			return err
		}))
	}
	move("confirmed", 1, 409)
	check("active")
	pay("deposit")
	move("confirmed", 1, 200)
	check("confirmed")
	if _, err := checkout("overflow", 1); !errors.Is(err, inventory.ErrCapacity) {
		t.Fatalf("extra kg: %v", err)
	}
	move("processing", 2, 200)
	producer := quote.Service{Organization: org, Store: shop, Actor: owner}
	var task string
	must(in(func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, owner, org, shop); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT id FROM tezroq.production_tasks WHERE order_id=$1 AND status='queued'`, order).Scan(&task)
	}))
	for i, to := range []string{"active", "review", "ready"} {
		must(in(func(tx pgx.Tx) error { return producer.Production(ctx, tx, task, i+1, to, "") }))
	}
	move("ready", 3, 200)
	pay("balance")
	move("completed", 4, 200)
	check("consumed")
	var ok bool
	must(admin.QueryRow(ctx, `SELECT count(*)=1 AND bool_and(status='completed') AND sum(total)=45000000
 AND (SELECT count(*)=2 AND sum(amount_minor)=45000000 FROM tezroq.payments WHERE order_id=$2)
 FROM tezroq.orders WHERE store_id=$1`, shop, order).Scan(&ok))
	if !ok {
		t.Fatal("expected one completed sale and two payments totaling 450 000 UZS")
	}
}
