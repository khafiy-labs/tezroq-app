package database

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// checkAtomicOrder covers A08, A23 and D04 of docs/product.md: the hold and the
// order of a buyer are written together or not at all.
func checkAtomicOrder(t *testing.T, dsn string) {
	const (
		org, other      = "10000000-0000-4000-8000-0000000e6001", "10000000-0000-4000-8000-0000000e6002"
		shop, foreign   = "20000000-0000-4000-8000-0000000e6001", "20000000-0000-4000-8000-0000000e6002"
		branch, second  = "d0000000-0000-4000-8000-0000000e6001", "d0000000-0000-4000-8000-0000000e6002"
		warehouse, far  = "e0000000-0000-4000-8000-0000000e6001", "e0000000-0000-4000-8000-0000000e6002"
		owner, stranger = "30000000-0000-4000-8000-0000000e6001", "30000000-0000-4000-8000-0000000e6002"
		token           = "1:test"
		seat            = "stores/" + shop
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
		must(execOK(admin.Exec(ctx, sql, args...)))
	}
	u, err := url.Parse(dsn)
	must(err)
	u.User = url.User(API)
	pool, err := Open(ctx, u.String(), API, "2", 5*time.Second)
	must(err)
	defer pool.Close()

	// Two tenants use the same branch and warehouse IDs. The first store also
	// has a second branch.
	for i, id := range []string{org, other} {
		s, slug, user := []string{shop, foreign}[i], []string{"atom", "atom-ikki"}[i], []string{owner, stranger}[i]
		exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,$2)`, id, slug)
		exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug,delivery_rates) VALUES ($1,$2,$3,$3,'{"Flat":1500000}')`, id, s, slug)
		exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, id, s, branch)
		exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, id, s, branch, warehouse)
		exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,$2)`, user, slug+"@example.org")
		exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')`, id, s, user)
		h := sha256.Sum256([]byte(slug))
		exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email',$2,$3,$4)`, h[:], slug+"@example.org", id, s)
		exec(`INSERT INTO tezroq.payment_methods(organization_id,store_id,method,enabled,kind,holder,account,confirmed_at,confirmed_by)
 VALUES ($1,$2,'transfer',true,'card','ALI VALIYEV','0000111122223333',now(),$3)`, id, s, user)
	}
	exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Ikkinchi')`, org, shop, second)
	exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name) VALUES ($1,$2,$3,$4,'Uzoq ombor')`, org, shop, second, far)

	// publish adds a product and keeps its variants by the SKU.
	variants := map[string]string{}
	publish := func(o, s, user, name string, skus ...string) {
		t.Helper()
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			w, err := catalog.Open(ctx, tx, user, o, s)
			if err != nil {
				return err
			}
			category, err := w.Category(ctx, name, nil)
			if err != nil {
				return err
			}
			p := catalog.Product{Category: category, Name: name, Unit: "pcs"}
			for _, sku := range skus {
				p.Variants = append(p.Variants, catalog.Variant{SKU: sku, Options: map[string]string{"color": sku}})
			}
			product, err := w.Create(ctx, p)
			if err != nil {
				return err
			}
			if err = w.Transition(ctx, product, "published"); err != nil {
				return err
			}
			rows, err := tx.Query(ctx, `SELECT sku,id::text FROM tezroq.variants WHERE product_id=$1`, product)
			if err != nil {
				return err
			}
			var sku, id string
			_, err = pgx.ForEachRow(rows, []any{&sku, &id}, func() error { variants[sku] = id; return nil })
			return err
		}))
	}
	publish(org, shop, owner, "Atlas", "qora", "oq", "yashil", "qizil", "kulrang")
	publish(org, shop, owner, "Kamar", "kamar")
	publish(other, foreign, stranger, "Begona", "begona")
	exec(`UPDATE tezroq.variants SET price_minor=20000000 WHERE store_id IN ($1,$2)`, shop, foreign)
	receive := func(o, s, user, site, sku, quantity string) {
		t.Helper()
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			return inventory.Apply(ctx, tx, user, o, s, "atom/"+site+sku, inventory.Movement{Kind: "receipt", Warehouse: site, Variant: variants[sku], Quantity: quantity})
		}))
	}
	receive(org, shop, owner, warehouse, "qora", "1")
	receive(org, shop, owner, warehouse, "oq", "3")
	receive(org, shop, owner, warehouse, "kamar", "20")
	// These are not remaining variants: another branch, off sale and no price.
	receive(org, shop, owner, far, "qora", "9")
	receive(org, shop, owner, far, "yashil", "9")
	receive(org, shop, owner, warehouse, "qizil", "9")
	receive(org, shop, owner, warehouse, "kulrang", "9")
	exec(`UPDATE tezroq.variants SET active=false WHERE id=$1`, variants["qizil"])
	exec(`UPDATE tezroq.variants SET price_minor=0 WHERE id=$1`, variants["kulrang"])
	receive(other, foreign, stranger, warehouse, "begona", "5")

	router := chi.NewRouter()
	service := login.Service{DB: pool, Origin: origin, Buyer: func(raw string, now time.Time) (login.Account, []byte) { return integrations.Telegram(token, raw, now) }}
	service.Register(router)
	cart.Register(router, store.Handler{DB: pool, Origin: origin})
	type caller struct{ cookie, telegram string }
	call := func(c caller, method, path, key, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		r.Header.Set("Idempotency-Key", key)
		r.Header.Set("X-Telegram-User", c.telegram)
		r.AddCookie(&http.Cookie{Name: "__Host-session", Value: c.cookie})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	expect := func(c caller, method, path, key, body string, status int, contains ...string) string {
		t.Helper()
		w := call(c, method, path, key, body)
		if w.Code != status {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, status, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("%s %s: missing %s in %s", method, path, part, w.Body)
			}
		}
		return w.Body.String()
	}
	enter := func(telegram string) caller {
		t.Helper()
		body, err := json.Marshal(map[string]string{"initData": signedInitData(token, telegram)})
		must(err)
		w := call(caller{}, "POST", "auth/telegram", "", string(body))
		if w.Code != 204 || len(w.Result().Cookies()) != 1 {
			t.Fatalf("Mini App login %d", w.Code)
		}
		return caller{w.Result().Cookies()[0].Value, telegram}
	}
	seller := caller{cookie: "atom"}
	ali, vali := enter("7601"), enter("7602")

	const checkout = "/checkout"
	// order builds a body for lines such as "qora 1".
	order := func(s, extra, revision string, lines ...string) string {
		items := []string{}
		for _, line := range lines {
			sku, quantity, _ := strings.Cut(line, " ")
			items = append(items, `{"variant_id":"`+variants[sku]+`","quantity":"`+quantity+`"}`)
		}
		if extra == "" {
			extra = options(s, "cash", "pickup")
		}
		return `{"lines":[` + strings.Join(items, ",") + `],"name":"Ali","phone":"901112233"` + extra + `,"pricing_revision":"` + revision + `"}`
	}
	// quote opens the cart and returns the order that the buyer can confirm.
	quote := func(c caller, slug, s, extra string, lines ...string) string {
		t.Helper()
		var out struct {
			Revision string `json:"pricing_revision"`
		}
		must(json.Unmarshal([]byte(expect(c, "POST", "shop/"+slug+checkout+"/preview", "", order(s, extra, "", lines...), 200)), &out))
		return order(s, extra, out.Revision, lines...)
	}
	placed := func(body string) string {
		t.Helper()
		var out map[string]string
		must(json.Unmarshal([]byte(body), &out))
		if out["order_id"] == "" {
			t.Fatalf("no order in %s", body)
		}
		return out["order_id"]
	}
	// written counts what an order can write, in both tenants, and the held stock.
	tables := []string{"orders", "order_items", "order_history", "reservations", "reservation_items", "stock_movements", "outbox", "customer_orders", "payment_attempts", "payments"}
	written := func() map[string]string {
		t.Helper()
		out := map[string]string{}
		for _, table := range tables {
			var n string
			must(admin.QueryRow(ctx, `SELECT count(*)::text FROM tezroq.`+table+` WHERE store_id IN ($1,$2)`, shop, foreign).Scan(&n))
			out[table] = n
		}
		var held, people string
		must(admin.QueryRow(ctx, `SELECT (SELECT string_agg(warehouse_id||variant_id::text||reserved||'/'||on_hand,',' ORDER BY store_id,warehouse_id,variant_id) FROM tezroq.stock_balances WHERE store_id IN ($1,$2)),
 ((SELECT count(*) FROM tezroq.buyers WHERE organization_id IN ($3,$4))+(SELECT count(*) FROM tezroq.customers WHERE organization_id IN ($3,$4)))::text`, shop, foreign, org, other).Scan(&held, &people))
		out["held"], out["people"] = held, people
		return out
	}
	same := func(what string, before map[string]string) {
		t.Helper()
		after := written()
		for k, v := range before {
			if after[k] != v {
				t.Fatalf("%s changed %s: %s, then %s", what, k, v, after[k])
			}
		}
	}
	number := func(sql string, args ...any) (n int) {
		t.Helper()
		must(admin.QueryRow(ctx, sql, args...).Scan(&n))
		return n
	}
	type short struct {
		Error struct {
			Code   string
			Fields []struct {
				Path      string
				Variant   string `json:"variant_id"`
				Available string
				Remaining []struct {
					Variant   string `json:"variant_id"`
					Options   []string
					Price     string `json:"price_minor"`
					Available string
				}
			}
		}
	}
	shortage := func(body string) short {
		t.Helper()
		var out short
		must(json.Unmarshal([]byte(body), &out))
		if out.Error.Code != "INSUFFICIENT_STOCK" || len(out.Error.Fields) != 1 || out.Error.Fields[0].Remaining == nil {
			t.Fatalf("shortage: %s", body)
		}
		return out
	}

	// D04 and A08. Both carts are open with one unit left, and they hold nothing.
	empty := written()
	bodies := map[caller]string{ali: quote(ali, "atom", shop, "", "qora 1"), vali: quote(vali, "atom", shop, "", "qora 1")}
	same("an open cart", empty)
	blocker, err := pgx.Connect(ctx, dsn)
	must(err)
	defer blocker.Close(ctx)
	const rounds = 8
	for round := range rounds {
		orders := number(`SELECT count(*) FROM tezroq.orders WHERE store_id=$1`, shop)
		holds := number(`SELECT count(*) FROM tezroq.reservations WHERE store_id=$1`, shop)
		// A lock on the last unit makes both transactions reach it together.
		tx, err := blocker.Begin(ctx)
		must(err)
		must(execOK(tx.Exec(ctx, `SELECT FROM tezroq.stock_balances WHERE store_id=$1 AND warehouse_id=$2 AND variant_id=$3 FOR UPDATE`, shop, warehouse, variants["qora"])))
		replies := map[caller]chan *httptest.ResponseRecorder{}
		for c, body := range bodies {
			reply := make(chan *httptest.ResponseRecorder, 1)
			replies[c] = reply
			go func() { reply <- call(c, "POST", "shop/atom"+checkout, fmt.Sprint("race-", round), body) }()
		}
		waiting := 0
		for range 100 {
			if waiting = number(`SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND usename='tezroq_api' AND wait_event_type='Lock'`); waiting == 2 {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		must(tx.Commit(ctx))
		var id, refusal string
		for c, reply := range replies {
			w := <-reply
			switch {
			case w.Code == 201 && id == "":
				id = placed(w.Body.String())
			case w.Code == 409 && refusal == "":
				refusal = w.Body.String()
			default:
				t.Fatalf("round %d, buyer %s: %d %s", round, c.telegram, w.Code, w.Body)
			}
		}
		if waiting != 2 {
			t.Fatalf("round %d: %d transactions waited for the last unit", round, waiting)
		}
		// The second buyer sees what remains of the product in this branch.
		out := shortage(refusal).Error.Fields[0]
		if out.Variant != variants["qora"] || out.Available != "0" || len(out.Remaining) != 1 || out.Remaining[0].Variant != variants["oq"] ||
			!slices.Equal(out.Remaining[0].Options, []string{"oq"}) || out.Remaining[0].Available != "3" || out.Remaining[0].Price != "20000000" {
			t.Fatalf("round %d: %s", round, refusal)
		}
		if a, b := number(`SELECT count(*) FROM tezroq.orders WHERE store_id=$1`, shop), number(`SELECT count(*) FROM tezroq.reservations WHERE store_id=$1`, shop); a != orders+1 || b != holds+1 {
			t.Fatalf("round %d: %d orders and %d holds", round, a-orders, b-holds)
		}
		// The order, its lines, the hold in the right branch, the audit entry and
		// the event exist together, and the deadline is a copy of the hold.
		var whole bool
		must(admin.QueryRow(ctx, `SELECT o.status='pending' AND o.total=20000000 AND o.branch_id=$2 AND o.payment_method='cash' AND o.hold_expires_at=r.expires_at AND r.status='active'
 AND r.expires_at BETWEEN now()+interval '14 minutes' AND now()+interval '15 minutes'
 AND (SELECT count(*)=1 AND bool_and(i.variant_id=$4 AND i.quantity=1 AND i.unit_price=20000000 AND i.name='Atlas') FROM tezroq.order_items i WHERE i.order_id=o.id)
 AND (SELECT count(*)=1 AND bool_and(m.warehouse_id=$3 AND m.variant_id=$4 AND m.reserved_delta=1 AND m.hand_delta=0) FROM tezroq.reservation_items i
 JOIN tezroq.stock_movements m ON (m.organization_id,m.store_id,m.id)=(i.organization_id,i.store_id,i.movement_id) WHERE i.reservation_id=r.id)
 AND (SELECT count(*)=1 AND bool_and(h.actor_id=o.actor_id AND h.reason='checkout' AND h.version=1) FROM tezroq.order_history h WHERE h.order_id=o.id)
 AND (SELECT count(*)=1 AND bool_and(x.kind='order.created.v1') FROM tezroq.outbox x WHERE x.order_id=o.id)
 FROM tezroq.orders o JOIN tezroq.reservations r ON r.id=o.reservation_id WHERE o.id=$1`, id, branch, warehouse, variants["qora"]).Scan(&whole))
		if !whole {
			t.Fatalf("round %d: the order is not complete", round)
		}
		if round < rounds-1 {
			exec(`UPDATE tezroq.stock_balances SET on_hand=on_hand+1 WHERE store_id=$1 AND warehouse_id=$2 AND variant_id=$3`, shop, warehouse, variants["qora"])
		}
	}
	if n := number(`SELECT count(*) FROM tezroq.stock_balances WHERE store_id=$1 AND reserved>on_hand`, shop); n != 0 {
		t.Fatalf("%d balances are oversold", n)
	}

	// One short line returns the other lines too. A new buyer leaves no profile.
	guest := enter("7603")
	exec(`UPDATE tezroq.stock_balances SET on_hand=on_hand+1 WHERE store_id=$1 AND warehouse_id=$2 AND variant_id=$3`, shop, warehouse, variants["qora"])
	mixed := quote(guest, "atom", shop, "", "kamar 2", "qora 1", "oq 1")
	exec(`UPDATE tezroq.stock_balances SET on_hand=on_hand-1 WHERE store_id=$1 AND warehouse_id=$2 AND variant_id=$3`, shop, warehouse, variants["qora"])
	before := written()
	refusal := shortage(expect(guest, "POST", "shop/atom"+checkout, "mixed", mixed, 409)).Error.Fields[0]
	// A variant that is already in the basket is not an alternative.
	if refusal.Path != "lines[1].quantity" || refusal.Variant != variants["qora"] || len(refusal.Remaining) != 0 {
		t.Fatalf("the short line: %+v", refusal)
	}
	same("a short line", before)

	// Any write that fails also returns everything.
	good := quote(guest, "atom", shop, "", "kamar 2", "oq 1")
	for _, table := range []string{"order_items", "order_history", "outbox", "reservation_items", "customer_orders"} {
		exec(`ALTER TABLE tezroq.` + table + ` ADD CONSTRAINT refuse_atom CHECK (store_id<>'` + shop + `') NOT VALID`)
		w := call(guest, "POST", "shop/atom"+checkout, "broken", good)
		exec(`ALTER TABLE tezroq.` + table + ` DROP CONSTRAINT refuse_atom`)
		if w.Code != 500 || !strings.Contains(w.Body.String(), "INTERNAL_ERROR") {
			t.Fatalf("without %s: %d %s", table, w.Code, w.Body)
		}
		same("an order without "+table, before)
	}

	// The same key and body return the same order. Another body is a conflict.
	id := placed(expect(guest, "POST", "shop/atom"+checkout, "broken", good, 201))
	before = written()
	if again := placed(expect(guest, "POST", "shop/atom"+checkout, "broken", good, 200)); again != id {
		t.Fatalf("a repeated request made %s, not %s", again, id)
	}
	expect(guest, "POST", "shop/atom"+checkout, "broken", strings.Replace(good, `"quantity":"2"`, `"quantity":"1"`, 1), 409, "IDEMPOTENCY_KEY_REUSED", `"order_id":"`+id+`"`)
	same("a repeated key", before)
	two := []string{quote(vali, "atom", shop, "", "kamar 1"), quote(vali, "atom", shop, "", "kamar 2")}
	reply := make(chan *httptest.ResponseRecorder, 10)
	for i := range 10 {
		go func() { reply <- call(vali, "POST", "shop/atom"+checkout, "two", two[i%2]) }()
	}
	made := map[int]int{}
	for range 10 {
		made[(<-reply).Code]++
	}
	if made[201] != 1 || made[200] != 4 || made[409] != 5 {
		t.Fatalf("one key with two bodies: %v", made)
	}

	// A list of remaining variants can be old. The next answer is right again.
	last := quote(guest, "atom", shop, "", "oq 2")
	expect(ali, "POST", "shop/atom"+checkout, "white", quote(ali, "atom", shop, "", "oq 2"), 201)
	if gone := shortage(expect(guest, "POST", "shop/atom"+checkout, "white", last, 409)).Error.Fields[0]; gone.Available != "0" || len(gone.Remaining) != 0 {
		t.Fatalf("the old list: %+v", gone)
	}

	// The tenants do not mix: not their variants, keys, orders or stock.
	before = written()
	expect(guest, "POST", "shop/atom"+checkout, "foreign", order(shop, "", "x", "begona 1"), 409, "PRODUCT_UNAVAILABLE")
	expect(guest, "POST", "shop/atom-ikki"+checkout, "foreign", order(foreign, "", "x", "kamar 1"), 409, "PRODUCT_UNAVAILABLE")
	same("a foreign variant", before)
	abroad := placed(expect(guest, "POST", "shop/atom-ikki"+checkout, "broken", quote(guest, "atom-ikki", foreign, "", "begona 1"), 201))
	if abroad == id {
		t.Fatal("two stores share a key")
	}
	expect(guest, "GET", "shop/atom/me/orders/"+abroad, "", "", 404)
	expect(vali, "GET", "shop/atom/me/orders/"+id, "", "", 404)
	expect(caller{cookie: "atom-ikki"}, "GET", seat+"/orders/"+id, "", "", 404)
	var visible int
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, stranger, other, foreign); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.orders WHERE store_id=$1)+(SELECT count(*) FROM tezroq.reservations WHERE store_id=$1)`, shop).Scan(&visible)
	}))
	if visible != 0 {
		t.Fatalf("another tenant sees %d rows", visible)
	}

	// A23. The store changes everything that the orders were made from.
	sent := placed(expect(guest, "POST", "shop/atom"+checkout, "sent", quote(guest, "atom", shop, options(shop, "transfer", "delivery")+`,"delivery":{"address":"Chilonzor 9"}`, "kamar 1"), 201))
	views := func() (out []string) {
		t.Helper()
		for _, x := range []string{id, sent} {
			out = append(out, expect(guest, "GET", "shop/atom/me/orders/"+x, "", "", 200), expect(seller, "GET", seat+"/orders/"+x, "", "", 200))
		}
		return out
	}
	old := views()
	if !strings.Contains(old[0], `"total_minor":"60000000"`) || !strings.Contains(old[0], `"hold_expires_at":"20`) || !strings.Contains(old[2], `"total_minor":"21500000"`) ||
		!strings.Contains(old[2], "0000111122223333") || !strings.Contains(old[2], `"delivery_minor":"1500000"`) {
		t.Fatalf("the orders: %s", old)
	}
	exec(`UPDATE tezroq.variants SET price_minor=99000000,combination=ARRAY['color','boshqa '||sku] WHERE store_id=$1`, shop)
	exec(`UPDATE tezroq.products SET name='Yangi nom' WHERE store_id=$1`, shop)
	exec(`UPDATE tezroq.stores SET delivery_rates='{"Flat":9900000}' WHERE id=$1`, shop)
	exec(`UPDATE tezroq.payment_methods SET holder='BOSHQA EGA',account='9999000099990000',enabled=false,version=version+1 WHERE store_id=$1`, shop)
	exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id) VALUES ($1,$2,1,1,
 '{"storefront":{"color":"#126755","logo":"","open":true,"require_name":true,"require_phone":true,"product_link":"","pickup_address":"Yunusobod 7","pickup_hours":"9:00"}}',$3)`, org, shop, owner)
	exec(`INSERT INTO tezroq.sales_policies(organization_id,store_id,version,terms,actor_id,activated_at) VALUES ($1,$2,1,
 '{"path":"direct","consultation":false,"pickup":true,"delivery":false,"payments":[{"method":"cash","timing":"receipt","fulfillments":["pickup"]}]}',$3,now())`, org, shop, owner)
	exec(`UPDATE tezroq.reservations SET expires_at=expires_at+interval '1 day' WHERE store_id=$1`, shop)
	expect(caller{}, "GET", "shop/atom", "", "", 200, "Yunusobod 7")
	for i, now := range views() {
		if now != old[i] {
			t.Fatalf("the order changed with the store:\n%s\n%s", old[i], now)
		}
	}
	var denied *pgconn.PgError
	if _, err = pool.Exec(ctx, `UPDATE tezroq.orders SET hold_expires_at=now()`); !errors.As(err, &denied) || denied.Code != "42501" {
		t.Fatalf("the API changes a deadline: %v", err)
	}

	// KHA-143. A cart from before the pause gets no order, and the pause does not
	// hide the order that exists.
	ready := quote(guest, "atom", shop, "", "kamar 1")
	before = written()
	for i, state := range []string{"paused", "inquiries_only"} {
		exec(`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id) VALUES ($1,$2,$3,$4,$5)`, org, shop, i+1, state, owner)
		expect(guest, "POST", "shop/atom"+checkout, "closed", ready, 409, "STORE_CLOSED")
		if again := placed(expect(guest, "POST", "shop/atom"+checkout, "broken", good, 200)); again != id {
			t.Fatalf("a closed store lost the order %s", id)
		}
		same("a store that is "+state, before)
	}
	exec(`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id) VALUES ($1,$2,3,'live',$3)`, org, shop, owner)
	expect(guest, "POST", "shop/atom"+checkout, "closed", ready, 201)
}
