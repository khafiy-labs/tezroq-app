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
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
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
	store.Handler{DB: pool, Origin: origin}.Register(router)
	cart.Register(router, store.Handler{DB: pool, Origin: origin})
	policy.Register(router, store.Handler{DB: pool, Origin: origin}, false)
	payment.Register(router, store.Handler{DB: pool, Origin: origin}, payment.Sandbox{})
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
 AND r.expires_at BETWEEN now()+interval '23 hours 59 minutes' AND now()+interval '24 hours'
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
		var n, prev map[string]any
		must(json.Unmarshal([]byte(now), &n))
		must(json.Unmarshal([]byte(old[i]), &prev))
		delete(n, "current_hold_expires_at")
		delete(prev, "current_hold_expires_at")
		// The immutable checkout snapshot remains unchanged. The synthetic
		// reservation extension above changes the exposed *current* transfer
		// deadline, not the original payment terms.
		if before, ok := prev["payment"].(map[string]any); ok {
			if after, ok := n["payment"].(map[string]any); ok {
				if old, ok := before["payment_deadline"].(string); ok {
					a, e := time.Parse(time.RFC3339Nano, old)
					must(e)
					b, e := time.Parse(time.RFC3339Nano, after["payment_deadline"].(string))
					must(e)
					if !b.Equal(a.Add(24 * time.Hour)) {
						t.Fatal("current payment deadline did not follow reservation")
					}
				}
				delete(before, "payment_deadline")
				delete(after, "payment_deadline")
				delete(before, "payment_expired")
				delete(after, "payment_expired")
			}
		}
		a, _ := json.Marshal(n)
		b, _ := json.Marshal(prev)
		if string(a) != string(b) {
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
	first := placed(expect(guest, "POST", "shop/atom"+checkout, "closed", ready, 201))
	// D05/D11: new policy changes new orders, original snapshots remain unchanged.
	deadline := func(id string) (original, current time.Time) {
		must(admin.QueryRow(ctx, `SELECT o.hold_expires_at,r.expires_at FROM tezroq.orders o JOIN tezroq.reservations r ON (r.organization_id,r.store_id,r.id)=(o.organization_id,o.store_id,o.reservation_id) WHERE o.id=$1`, id).Scan(&original, &current))
		return
	}
	oldDeadline, _ := deadline(first)
	var defaultDay bool
	must(admin.QueryRow(ctx, `SELECT abs(extract(epoch FROM o.hold_expires_at-h.created_at)-86400)<60 FROM tezroq.orders o JOIN tezroq.order_history h ON (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) AND h.version=1 WHERE o.id=$1`, first).Scan(&defaultDay))
	if !defaultDay {
		t.Fatal("D05 default cash hold is not 24h")
	}
	policyBody := `{"expected_version":1,"terms":{"path":"direct","consultation":false,"pickup":true,"delivery":false,"payments":[{"method":"cash","timing":"receipt","fulfillments":["pickup"]}],"deadlines":{"cash_hold_minutes":60,"transfer_minutes":15,"receipt_review_minutes":1440,"quote_minutes":4320,"individual_payment_minutes":1440,"pickup_minutes":2880}}}`
	expect(seller, "PUT", seat+"/sales-policy/v2/draft", "", strings.Replace(policyBody, `"cash_hold_minutes":60`, `"cash_hold_minutes":0`, 1), 422)
	expect(seller, "PUT", seat+"/sales-policy/draft", "", policyBody, 422, "terms.deadlines")
	expect(seller, "PUT", seat+"/sales-policy/v2/draft", "", policyBody, 200, `"cash_hold_minutes":60`)
	expect(seller, "POST", seat+"/sales-policy/v2/activate", "", `{"expected_version":2}`, 200, `"cash_hold_minutes":60`)
	// The closed v1 Terms schema must remain valid even with non-default
	// deadlines. An old editor's save must not silently reset those values.
	legacy := func(body string) {
		t.Helper()
		if strings.Contains(body, `"deadlines"`) {
			t.Fatal("legacy policy response contains v2 deadlines")
		}
	}
	legacy(expect(seller, "GET", seat+"/sales-policy", "", "", 200))
	expect(seller, "GET", seat+"/sales-policy/v2", "", "", 200, `"cash_hold_minutes":60`)
	expect(caller{cookie: "atom-ikki"}, "GET", seat+"/sales-policy/v2", "", "", 404)
	legacy(expect(seller, "PUT", seat+"/sales-policy/draft", "", `{"expected_version":2,"terms":{"path":"direct","consultation":false,"pickup":true,"delivery":false,"payments":[{"method":"cash","timing":"receipt","fulfillments":["pickup"]}]}}`, 200))
	expect(seller, "GET", seat+"/sales-policy/v2", "", "", 200, `"cash_hold_minutes":60`, `"draft":{"version":3`)
	legacy(expect(seller, "POST", seat+"/sales-policy/activate", "", `{"expected_version":3}`, 200))
	expect(seller, "GET", seat+"/sales-policy/v2", "", "", 200, `"cash_hold_minutes":60`, `"active":{"version":3`)
	orderFor := func(key string) string {
		return placed(expect(guest, "POST", "shop/atom"+checkout, key, quote(guest, "atom", shop, "", "kamar 1"), 201))
	}
	confirmed, extended := orderFor("confirm-deadline"), orderFor("extend-deadline")
	paid, reviewing := orderFor("paid-deadline"), orderFor("review-deadline")
	if orig, _ := deadline(confirmed); orig.Before(time.Now().Add(59*time.Minute)) || orig.After(time.Now().Add(61*time.Minute)) {
		t.Fatalf("new duration %v", orig)
	}
	if orig, _ := deadline(first); !orig.Equal(oldDeadline) {
		t.Fatal("old deadline changed")
	}
	expect(seller, "POST", seat+"/orders/"+confirmed+"/transitions", "confirm-deadline", `{"expected_version":1,"status":"confirmed","reason":"accepted"}`, 200)
	original, _ := deadline(extended)
	later := time.Now().UTC().Add(3 * time.Hour).Truncate(time.Microsecond)
	patch := fmt.Sprintf(`{"expected_version":1,"deadline":%q,"reason":"buyer requested more time"}`, later.Format(time.RFC3339Nano))
	expect(seller, "PATCH", seat+"/orders/"+extended+"/deadline", "extend-deadline", patch, 200)
	expect(seller, "PATCH", seat+"/orders/"+extended+"/deadline", "extend-deadline", patch, 200)
	expect(caller{cookie: "atom-ikki"}, "PATCH", seat+"/orders/"+extended+"/deadline", "other", patch, 404)
	if orig, current := deadline(extended); !orig.Equal(original) || !current.Equal(later) {
		t.Fatalf("extension: %v %v", orig, current)
	}
	if n := number(`SELECT count(*) FROM tezroq.order_history WHERE order_id=$1 AND reason LIKE 'hold_deadline_extended:%' AND internal_note IS NOT NULL`, extended); n != 1 {
		t.Fatal("missing extension audit")
	}
	// Synthetic receipt and open review protect pending cash holds even after expiry.
	exec(`INSERT INTO tezroq.payments(organization_id,store_id,order_id,actor_id,method,source,request_key,currency,amount_minor) VALUES($1,$2,$3,$4,'cash','deadline-test','deadline-test','UZS',100)`, org, shop, paid, owner)
	var proof string
	must(admin.QueryRow(ctx, `INSERT INTO tezroq.media(organization_id,store_id,owner_id,mime,expires_at) VALUES($1,$2,$3,'image/png',now()+interval '1 hour') RETURNING id`, org, shop, owner).Scan(&proof))
	exec(`INSERT INTO tezroq.payment_attempts(organization_id,store_id,order_id,actor_id,request_key,method,currency,amount_minor,status,receipt_id,receipt_hash,submitted_at) VALUES($1,$2,$3,$4,'review-deadline','transfer','UZS',100,'pending_review',$5,decode(repeat('ab',32),'hex'),now())`, org, shop, reviewing, owner, proof)
	exec(`UPDATE tezroq.reservations SET expires_at=now()-interval '1 second' WHERE id IN (SELECT reservation_id FROM tezroq.orders WHERE id IN ($1,$2,$3,$4))`, first, confirmed, paid, reviewing)
	wu := *u
	wu.User = url.User(Worker)
	wp, err := Open(ctx, wu.String(), Worker, "1", 5*time.Second)
	must(err)
	defer wp.Close()
	var stale string
	must(admin.QueryRow(ctx, `SELECT reservation_id::text FROM tezroq.orders WHERE id=$1`, extended).Scan(&stale))
	must(WithinTx(ctx, wp, func(tx pgx.Tx) error {
		if err := tenant.Scope(ctx, tx, org, shop); err != nil {
			return err
		}
		var allowed bool
		if err := tx.QueryRow(ctx, `SELECT tezroq.expire_order_hold($1,$2,$3)`, org, shop, stale).Scan(&allowed); err != nil {
			return err
		}
		if allowed {
			return fmt.Errorf("stale timer released an extended hold")
		}
		return nil
	}))
	sweeps := make(chan error, 2)
	for range 2 {
		go func() { sweeps <- inventory.Sweep(ctx, wp) }()
	}
	must(<-sweeps)
	must(<-sweeps)
	for id, want := range map[string]string{first: "cancelled/released", confirmed: "confirmed/confirmed", extended: "pending/active", paid: "pending/active", reviewing: "pending/active"} {
		var got string
		must(admin.QueryRow(ctx, `SELECT o.status||'/'||r.status FROM tezroq.orders o JOIN tezroq.reservations r ON (r.organization_id,r.store_id,r.id)=(o.organization_id,o.store_id,o.reservation_id) WHERE o.id=$1`, id).Scan(&got))
		if got != want {
			t.Fatalf("expiry %s: %s want %s", id, got, want)
		}
	}
	if n := number(`SELECT count(*) FROM tezroq.stock_movements m JOIN tezroq.reservation_items ri ON m.request_key='expiry/'||ri.movement_id::text JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.reservation_id)=(ri.organization_id,ri.store_id,ri.reservation_id) WHERE o.id=$1 AND m.organization_id=o.organization_id AND m.store_id=o.store_id AND m.kind='release'`, first); n != 1 {
		t.Fatal("cash hold released more than once or not released")
	}
	if n := number(`SELECT count(*) FROM tezroq.order_history WHERE order_id=$1 AND reason='system_cash_hold_expired'`, first); n != 1 {
		t.Fatal("cash cancellation was not exactly once")
	}
	// D10, D13, A12: ready cash pickup has an independent fulfillment, not
	// an implicit paid completion. Even a stale pickup task cannot free stock.
	orderPath := seat + "/orders/" + confirmed
	change := func(key, status string, version int, want int) {
		expect(seller, "POST", orderPath+"/transitions", key, fmt.Sprintf(`{"expected_version":%d,"status":%q,"reason":"pickup test"}`, version, status), want)
	}
	change("ready-pickup", "ready", 2, 200)
	var dueOK bool
	must(admin.QueryRow(ctx, `SELECT due_at=ready_at+interval '48 hours' AND handed_at IS NULL FROM tezroq.pickup_fulfillments WHERE order_id=$1`, confirmed).Scan(&dueOK))
	if !dueOK {
		t.Fatal("missing pickup deadline")
	}
	expect(seller, "GET", orderPath, "", "", 200, `"pickup":{`, `"due_at":`)
	expect(guest, "GET", "shop/atom/me/orders/"+confirmed, "", "", 200, `"pickup":{`)
	exec(`UPDATE tezroq.pickup_fulfillments SET ready_at=now()-interval '49 hours',due_at=now()-interval '1 hour' WHERE order_id=$1`, confirmed)
	must(cart.SweepPickups(ctx, wp))
	must(cart.SweepPickups(ctx, wp))
	var late time.Time
	must(admin.QueryRow(ctx, `SELECT overdue_at FROM tezroq.pickup_fulfillments WHERE order_id=$1`, confirmed).Scan(&late))
	must(admin.QueryRow(ctx, `SELECT status='confirmed' FROM tezroq.reservations WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, confirmed).Scan(&dueOK))
	if !dueOK {
		t.Fatal("overdue pickup lost the hold")
	}
	appointment := time.Now().UTC().Add(72 * time.Hour).Truncate(time.Microsecond)
	appointmentBody := fmt.Sprintf(`{"expected_version":3,"appointment":%q,"reason":"buyer agreed later pickup"}`, appointment.Format(time.RFC3339Nano))
	expect(seller, "PATCH", orderPath+"/pickup-time", "pickup-time", appointmentBody, 200)
	expect(seller, "PATCH", orderPath+"/pickup-time", "pickup-time", appointmentBody, 200)
	must(cart.SweepPickups(ctx, wp))
	must(admin.QueryRow(ctx, `SELECT due_at=agreed_at+interval '48 hours' AND overdue_at IS NULL FROM tezroq.pickup_fulfillments WHERE order_id=$1`, confirmed).Scan(&dueOK))
	if !dueOK {
		t.Fatal("later appointment not respected")
	}
	change("premature-complete", "completed", 4, 409)
	expect(caller{cookie: "atom-ikki"}, "POST", orderPath+"/transitions", "foreign-pickup", `{"expected_version":4,"status":"handed_over","reason":"foreign"}`, 404)
	handovers := make(chan int, 2)
	for range 2 {
		go func() {
			handovers <- call(seller, "POST", orderPath+"/transitions", "physical", `{"expected_version":4,"status":"handed_over","reason":"pickup test"}`).Code
		}()
	}
	if a, b := <-handovers, <-handovers; a != 200 || b != 200 {
		t.Fatalf("parallel handover: %d %d", a, b)
	}
	change("duplicate-physical", "handed_over", 5, 409)
	change("cancel-handed", "cancelled", 5, 409)
	change("unpaid-complete", "completed", 5, 409)
	must(admin.QueryRow(ctx, `SELECT o.status='ready' AND r.status='consumed' AND p.handed_at IS NOT NULL AND (SELECT count(*) FROM tezroq.stock_movements m JOIN tezroq.reservation_items ri ON m.request_key='order/'||ri.movement_id::text AND m.organization_id=ri.organization_id AND m.store_id=ri.store_id WHERE ri.reservation_id=r.id AND m.kind='handover')=1 FROM tezroq.orders o JOIN tezroq.reservations r ON (r.organization_id,r.store_id,r.id)=(o.organization_id,o.store_id,o.reservation_id) JOIN tezroq.pickup_fulfillments p ON (p.organization_id,p.store_id,p.order_id)=(o.organization_id,o.store_id,o.id) WHERE o.id=$1`, confirmed).Scan(&dueOK))
	if !dueOK {
		t.Fatal("physical handover was not recorded exactly once")
	}
	var total string
	must(admin.QueryRow(ctx, `SELECT total::text FROM tezroq.orders WHERE id=$1`, confirmed).Scan(&total))
	var journalOK bool
	must(admin.QueryRow(ctx, `SELECT count(*)=1 AND sum(amount_minor)::text=$2 AND bool_and(debit='receivable' AND credit='sales') FROM tezroq.journal_entries WHERE order_id=$1 AND kind='handover'`, confirmed, total).Scan(&journalOK))
	if !journalOK {
		t.Fatal("unpaid physical handover did not recognize receivable")
	}
	cashBody := fmt.Sprintf(`{"amount_minor":%q,"currency":"UZS","method":"cash","reference":"pickup-cash","confirmed":true}`, total)
	cashReplies := make(chan *httptest.ResponseRecorder, 2)
	for _, key := range []string{"pickup-cash", "pickup-cash"} {
		go func() { cashReplies <- call(seller, "POST", orderPath+"/payments", key, cashBody) }()
	}
	var receiptID string
	for range 2 {
		reply := <-cashReplies
		if reply.Code != 201 {
			t.Fatalf("cash receipt: %d %s", reply.Code, reply.Body)
		}
		var x map[string]string
		must(json.Unmarshal(reply.Body.Bytes(), &x))
		if receiptID != "" && x["id"] != receiptID {
			t.Fatal("cash receipt was duplicated")
		}
		receiptID = x["id"]
	}
	expect(seller, "POST", orderPath+"/payments", "pickup-cash-other-key", cashBody, 409)
	expect(seller, "POST", orderPath+"/payments", "pickup-cash-conflict", strings.Replace(cashBody, `"amount_minor":`+fmt.Sprintf("%q", total), `"amount_minor":"1"`, 1), 409)
	must(admin.QueryRow(ctx, `SELECT count(*)=1 AND sum(amount_minor)::text=$2 AND bool_and(debit='cash' AND credit='receivable') FROM tezroq.journal_entries WHERE order_id=$1 AND kind='receipt'`, confirmed, total).Scan(&journalOK))
	if !journalOK {
		t.Fatal("cash after pickup must settle the receivable exactly once")
	}

	v := number(`SELECT max(version)::int FROM tezroq.order_history WHERE order_id=$1`, confirmed)
	change("final-paid", "completed", v, 200)
	change("final-paid", "completed", v, 200)
	must(admin.QueryRow(ctx, `SELECT status='completed' FROM tezroq.orders WHERE id=$1`, confirmed).Scan(&dueOK))
	if !dueOK {
		t.Fatal("paid handed order did not complete")
	}

	must(admin.QueryRow(ctx, `SELECT count(*)=1 AND sum(amount_minor)::text=$2 FROM tezroq.journal_entries WHERE order_id=$1 AND kind='handover'`, confirmed, total).Scan(&journalOK))
	if !journalOK {
		t.Fatal("completion recognized a sale twice")
	}
	must(admin.QueryRow(ctx, `SELECT sum(debit_minor)=sum(credit_minor) FROM tezroq.journal_lines WHERE order_id=$1`, confirmed).Scan(&journalOK))
	if !journalOK {
		t.Fatal("journal unbalanced")
	}

	// A28: a branch seller is not a cashier or refund approver; both failures
	// create the fixed refusal audit without cash or refund writes.
	noFinance := "30000000-0000-4000-8000-0000000e6003"
	exec(`INSERT INTO tezroq.users(id,email) VALUES($1,'no-cash@example.org')`, noFinance)
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES($1,$2,$3,'seller')`, org, shop, noFinance)
	exec(`INSERT INTO tezroq.member_scopes(organization_id,store_id,user_id,branch_id) VALUES($1,$2,$3,$4)`, org, shop, noFinance, branch)
	fh := sha256.Sum256([]byte("no-cash"))
	exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email','no-cash@example.org',$2,$3)`, fh[:], org, shop)
	deniedCaller := caller{cookie: "no-cash"}
	expect(deniedCaller, "POST", orderPath+"/payments", "no-cash", cashBody, 403)
	expect(deniedCaller, "POST", seat+"/payments/"+receiptID+"/refunds", "no-refund", `{"currency":"UZS","amount_minor":"1","reason":"test"}`, 403)
	if n := number(`SELECT count(*) FROM tezroq.audit_log WHERE organization_id=$1 AND store_id=$2 AND actor_id=$3 AND resource='payment_refusal'`, org, shop, noFinance); n != 2 {
		t.Fatalf("refusal audit: %d", n)
	}
	if n := number(`SELECT count(*) FROM tezroq.payments WHERE order_id=$1`, confirmed); n != 1 {
		t.Fatal("denied cash changed receipts")
	}
	if n := number(`SELECT count(*) FROM tezroq.disbursements WHERE payment_id=$1`, receiptID); n != 0 {
		t.Fatal("denied refund changed accounting")
	}

	// A26: a separate synthetic store has ten price inquiries, three orders and
	// two real ledger entries. No order has been handed over yet.
	foreignSeller := caller{cookie: "atom-ikki"}
	foreignSeat := "stores/" + foreign
	for range 10 {
		exec(`INSERT INTO tezroq.quotes(organization_id,store_id,warehouse_id,contact,request,actor_id) VALUES($1,$2,$3,'synthetic buyer','fixture request',$4)`, other, foreign, warehouse, stranger)
	}
	twoMore := []string{abroad}
	for _, key := range []string{"report-order-2", "report-order-3"} {
		twoMore = append(twoMore, placed(expect(guest, "POST", "shop/atom-ikki"+checkout, key, quote(guest, "atom-ikki", foreign, "", "begona 1"), 201)))
	}
	for i, id := range twoMore[:2] {
		key := fmt.Sprintf("report-receipt-%d", i)
		expect(foreignSeller, "POST", foreignSeat+"/orders/"+id+"/payments", key, fmt.Sprintf(`{"amount_minor":"1000","currency":"UZS","method":"cash","reference":%q,"confirmed":true}`, key), 201)
	}
	var day string
	must(admin.QueryRow(ctx, `SELECT (now() AT TIME ZONE time_zone)::date::text FROM tezroq.stores WHERE id=$1`, foreign).Scan(&day))
	requiredReport := []string{`"inquiries":10`, `"orders":3`, `"payment_count":2`, `"order_value_minor":"60000000"`, `"receipts_minor":"2000"`, `"sales_minor":"0"`, `"completed_orders":0`, `"journal_warning":false`}
	expect(foreignSeller, "GET", foreignSeat+"/reports/sales?day="+day, "", "", 200, requiredReport...)
	expect(foreignSeller, "GET", foreignSeat+"/reports/sales/range?from="+day+"&to="+day, "", "", 200, requiredReport...)

	// C09/C10/D18: actual synthetic five-unit sale, frozen line return, two
	// finance actors and distinct receipts compete for a single entitlement.
	publish(org, shop, owner, "Return fixture", "return-a", "return-b")
	receive(org, shop, owner, warehouse, "return-a", "10")
	receive(org, shop, owner, warehouse, "return-b", "10")
	exec(`UPDATE tezroq.variants SET price_minor=6250000 WHERE id=$1`, variants["return-a"])
	exec(`UPDATE tezroq.variants SET price_minor=7000000 WHERE id=$1`, variants["return-b"])
	buyerReturn := enter("7604")
	sale := placed(expect(buyerReturn, "POST", "shop/atom"+checkout, "return-order", quote(buyerReturn, "atom", shop, "", "return-a 4", "return-b 1"), 201))
	rp := seat + "/orders/" + sale
	expect(seller, "POST", rp+"/returns", "too-early", `{"line_no":1,"quantity":"1","reason":"early"}`, 409)
	expect(seller, "POST", rp+"/transitions", "return-confirm", `{"expected_version":1,"status":"confirmed","reason":"fixture"}`, 200)
	expect(seller, "POST", rp+"/transitions", "return-ready", `{"expected_version":2,"status":"ready","reason":"fixture"}`, 200)
	expect(seller, "POST", rp+"/transitions", "return-handed", `{"expected_version":3,"status":"handed_over","reason":"fixture"}`, 200)
	receipt := func(c caller, key string) string {
		var p map[string]string
		must(json.Unmarshal([]byte(expect(c, "POST", rp+"/payments", key, fmt.Sprintf(`{"amount_minor":"16000000","currency":"UZS","method":"cash","reference":%q,"confirmed":true}`, key), 201)), &p))
		return p["id"]
	}
	financeID := "30000000-0000-4000-8000-0000000e6004"
	exec(`INSERT INTO tezroq.users(id,email) VALUES($1,'refund-finance@example.org')`, financeID)
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES($1,$2,$3,'finance')`, org, shop, financeID)
	digest := sha256.Sum256([]byte("refund-finance"))
	exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email','refund-finance@example.org',$2,$3)`, digest[:], org, shop)
	cashier := caller{cookie: "refund-finance"}
	p1, p2 := receipt(seller, "return-money-a"), receipt(cashier, "return-money-b")
	expect(seller, "POST", rp+"/transitions", "return-complete", `{"expected_version":4,"status":"completed","reason":"fixture"}`, 200)
	line := number(`SELECT line_no FROM tezroq.order_items WHERE order_id=$1 AND variant_id=$2`, sale, variants["return-b"])
	stock := func() int {
		return number(`SELECT on_hand::int FROM tezroq.stock_balances WHERE store_id=$1 AND warehouse_id=$2 AND variant_id=$3`, shop, warehouse, variants["return-b"])
	}
	initial := stock()
	approval := fmt.Sprintf(`{"line_no":%d,"quantity":"1","reason":"fixture return"}`, line)
	var ret map[string]any
	must(json.Unmarshal([]byte(expect(seller, "POST", rp+"/returns", "return-line", approval, 200)), &ret))
	rid := ret["return_id"].(string)
	expect(seller, "POST", rp+"/returns", "return-line", approval, 200)
	expect(seller, "POST", rp+"/returns", "extra-return", approval, 409)
	expect(seller, "GET", rp, "", "", 200, `"return_approved_minor":"7000000"`, `"refund_due_minor":"7000000"`, `"due_minor":"0"`)
	if stock() != initial {
		t.Fatal("approval restocked unreceived item")
	}
	type refundResult struct {
		c         caller
		path, key string
		code      int
	}
	refunds := make(chan refundResult, 2)
	rb := `{"amount_minor":"7000000","currency":"UZS","reason":"fixture return"}`
	for _, x := range []refundResult{{seller, seat + "/payments/" + p1 + "/refunds", "refund-c09-a", 0}, {cashier, seat + "/payments/" + p2 + "/refunds", "refund-c09-b", 0}} {
		go func() { x.code = call(x.c, "POST", x.path, x.key, rb).Code; refunds <- x }()
	}
	a, b := <-refunds, <-refunds
	if a.code != 201 {
		a, b = b, a
	}
	if a.code != 201 || b.code != 409 {
		t.Fatalf("return refund race: %d %d", a.code, b.code)
	}
	expect(a.c, "POST", a.path+"/confirm", a.key, rb, 201)
	expect(a.c, "POST", a.path+"/confirm", a.key, rb, 201)
	expect(seller, "GET", rp, "", "", 200, `"paid_minor":"25000000"`, `"payable_minor":"25000000"`, `"refund_due_minor":"0"`, `"due_minor":"0"`, `"status":"completed"`)
	if stock() != initial {
		t.Fatal("refund restocked unreceived item")
	}
	receiveBody := fmt.Sprintf(`{"warehouse_id":%q,"good_quantity":"1"}`, warehouse)
	received := make(chan int, 2)
	for range 2 {
		go func() {
			received <- call(seller, "POST", rp+"/returns/"+rid+"/receive", "physical-return", receiveBody).Code
		}()
	}
	if x, y := <-received, <-received; x != 200 || y != 200 {
		t.Fatalf("return receive race %d %d", x, y)
	}
	expect(seller, "POST", rp+"/returns/"+rid+"/receive", "physical-other", receiveBody, 409)
	if stock() != initial+1 {
		t.Fatal("returned stock not added exactly once")
	}
	expect(seller, "GET", rp, "", "", 200, `"good_quantity":"1.000000"`)
	// A13/A27 paid cancellation releases only its reservation; inventory
	// does not increase, money remains an explicit refund obligation.
	cancelSale := placed(expect(buyerReturn, "POST", "shop/atom"+checkout, "cancel-paid-order", quote(buyerReturn, "atom", shop, "", "return-b 1"), 201))
	cp := seat + "/orders/" + cancelSale
	beforeStock := stock()
	expect(seller, "POST", cp+"/payments", "cancel-paid-money", `{"amount_minor":"7000000","currency":"UZS","method":"cash","reference":"cancel-paid-money","confirmed":true}`, 201)
	expect(seller, "POST", cp+"/transitions", "cancel-paid-transition", `{"expected_version":1,"status":"cancelled","reason":"fixture"}`, 200)
	expect(seller, "GET", cp, "", "", 200, `"refund_due_minor":"7000000"`, `"due_minor":"0"`, `"status":"cancelled"`)
	if stock() != beforeStock {
		t.Fatal("cancelled unissued order invented physical stock")
	}

	// D18: same line of exactly five pieces; one physical return retried
	// twice, then a damaged piece accepted without any physical stock credit.
	five := placed(expect(buyerReturn, "POST", "shop/atom"+checkout, "five-items", quote(buyerReturn, "atom", shop, "", "return-a 5"), 201))
	fp := seat + "/orders/" + five
	expect(seller, "POST", fp+"/transitions", "five-confirm", `{"expected_version":1,"status":"confirmed","reason":"fixture"}`, 200)
	expect(seller, "POST", fp+"/transitions", "five-ready", `{"expected_version":2,"status":"ready","reason":"fixture"}`, 200)
	expect(seller, "POST", fp+"/transitions", "five-handed", `{"expected_version":3,"status":"handed_over","reason":"fixture"}`, 200)
	expect(seller, "POST", fp+"/returns", "fractional", `{"line_no":1,"quantity":"0.5","reason":"fixture"}`, 409)
	fiveBefore := number(`SELECT on_hand::int FROM tezroq.stock_balances WHERE store_id=$1 AND warehouse_id=$2 AND variant_id=$3`, shop, warehouse, variants["return-a"])
	retOne := `{"line_no":1,"quantity":"1","reason":"fixture"}`
	var one map[string]any
	must(json.Unmarshal([]byte(expect(seller, "POST", fp+"/returns", "five-one", retOne, 200)), &one))
	expect(seller, "POST", fp+"/returns", "five-one", retOne, 200)
	expect(seller, "GET", fp, "", "", 200, `"return_approved_minor":"6250000"`, `"refund_due_minor":"0"`)
	onePath := fp + "/returns/" + one["return_id"].(string) + "/receive"
	expect(seller, "POST", onePath, "five-good", receiveBody, 200)
	expect(seller, "POST", onePath, "five-good", receiveBody, 200)
	var damage map[string]any
	must(json.Unmarshal([]byte(expect(seller, "POST", fp+"/returns", "five-damaged", retOne, 200)), &damage))
	expect(seller, "POST", fp+"/returns/"+damage["return_id"].(string)+"/receive", "five-zero", fmt.Sprintf(`{"warehouse_id":%q,"good_quantity":"0"}`, warehouse), 200)
	if number(`SELECT on_hand::int FROM tezroq.stock_balances WHERE store_id=$1 AND warehouse_id=$2 AND variant_id=$3`, shop, warehouse, variants["return-a"]) != fiveBefore+1 {
		t.Fatal("D18 damaged or duplicate return changed stock")
	}
	expect(seller, "POST", fp+"/returns", "five-too-many", `{"line_no":1,"quantity":"4","reason":"fixture"}`, 409)

}
