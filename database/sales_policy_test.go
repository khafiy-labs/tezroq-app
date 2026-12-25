package database

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/pressly/goose/v3"
)

// options selects a payment method and a way to receive an order of the shop,
// as fields of a checkout body.
func options(shop, method, way string) string {
	return `,"fulfillment_option_id":"` + policy.OptionID(shop, "fulfillment", way) + `","payment_option_id":"` + policy.OptionID(shop, "payment", method) + `"`
}

// way is how a checkout body with these fields receives the order.
func way(fields string) string {
	if strings.Contains(fields, `"delivery":`) {
		return "delivery"
	}
	return "pickup"
}

// checkSalesPolicy covers the versions of the sales terms and what they allow
// at checkout: D03, A04 and A29 of docs/product.md. No money moves.
func checkSalesPolicy(t *testing.T, dsn string) {
	const (
		org, other        = "10000000-0000-4000-8000-0000000e4001", "10000000-0000-4000-8000-0000000e4002"
		shop, foreign     = "20000000-0000-4000-8000-0000000e4001", "20000000-0000-4000-8000-0000000e4002"
		branch, warehouse = "d0000000-0000-4000-8000-0000000e4001", "e0000000-0000-4000-8000-0000000e4001"
		token             = "1:test"
		preview, checkout = "shop/shart/checkout/preview", "shop/shart/checkout"
		seat              = "stores/" + shop
		read              = seat + "/sales-policy"
		draft, activate   = read + "/draft", read + "/activate"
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
	pool, err := Open(ctx, u.String(), API, "2", 2*time.Second)
	must(err)
	defer pool.Close()

	for i, id := range []string{org, other} {
		s, slug := []string{shop, foreign}[i], []string{"shart", "shart-ikki"}[i]
		exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,$2)`, id, slug)
		exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)`, id, s, slug)
		exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, id, s, branch)
		exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, id, s, branch, warehouse)
	}
	users := map[string]string{}
	for i, role := range []string{"owner", "seller", "finance", "stranger", "courier", "courier2", "foreigncourier"} {
		id, o, s, r := fmt.Sprintf("30000000-0000-4000-8000-0000000e400%d", i), org, shop, role
		if role == "stranger" {
			o, s, r = other, foreign, "owner"
		}
		if role == "courier2" {
			r = "courier"
		}
		if role == "foreigncourier" {
			o, s, r = other, foreign, "courier"
		}
		users[role] = id
		exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,$2)`, id, "policy-"+role+"@example.org")
		exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,$4)`, o, s, id, r)
		h := sha256.Sum256([]byte("policy-" + role))
		exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email',$2,$3,$4)`, h[:], "policy-"+role+"@example.org", o, s)
	}
	var variant string
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		w, err := catalog.Open(ctx, tx, users["owner"], org, shop)
		if err != nil {
			return err
		}
		category, err := w.Category(ctx, "Tortlar", nil)
		if err != nil {
			return err
		}
		product, err := w.Create(ctx, catalog.Product{Category: category, Name: "Tort", Unit: "pcs", Variants: []catalog.Variant{{SKU: "TORT", Options: map[string]string{"size": "M"}}}})
		if err != nil {
			return err
		}
		if err = w.Transition(ctx, product, "published"); err != nil {
			return err
		}
		if err = tx.QueryRow(ctx, `SELECT id::text FROM tezroq.variants WHERE product_id=$1`, product).Scan(&variant); err != nil {
			return err
		}
		return inventory.Apply(ctx, tx, users["owner"], org, shop, "policy-receipt", inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: variant, Quantity: "50"})
	}))
	exec(`UPDATE tezroq.variants SET price_minor=45000000 WHERE id=$1`, variant)

	router := chi.NewRouter()
	service := login.Service{DB: pool, Origin: origin, Buyer: func(raw string, now time.Time) (login.Account, []byte) { return integrations.Telegram(token, raw, now) }}
	service.Register(router)
	stores := store.Handler{DB: pool, Origin: origin}
	stores.Register(router)
	cart.Register(router, stores)
	payment.Register(router, stores, payment.Sandbox{})
	policy.Register(router, stores, true)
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
	absent := func(text string, parts ...string) {
		t.Helper()
		for _, part := range parts {
			if strings.Contains(text, part) {
				t.Fatalf("unexpected %s in %s", part, text)
			}
		}
	}
	owner, seller, finance, stranger := caller{cookie: "policy-owner"}, caller{cookie: "policy-seller"}, caller{cookie: "policy-finance"}, caller{cookie: "policy-stranger"}
	login, err := json.Marshal(map[string]string{"initData": signedInitData(token, "7401")})
	must(err)
	entry := call(caller{}, "POST", "auth/telegram", "", string(login))
	if entry.Code != 204 || len(entry.Result().Cookies()) != 1 {
		t.Fatalf("Mini App login %d", entry.Code)
	}
	buyer := caller{entry.Result().Cookies()[0].Value, "7401"}

	order := func(extra, revision string) string {
		return `{"lines":[{"variant_id":"` + variant + `","quantity":"1"}],"name":"Ali","phone":"901112233"` + extra + `,"pricing_revision":"` + revision + `"}`
	}
	quote := func(extra string, contains ...string) (revision, text string) {
		t.Helper()
		text = expect(buyer, "POST", preview, "", order(extra, ""), 200, contains...)
		var out struct {
			Revision string `json:"pricing_revision"`
		}
		must(json.Unmarshal([]byte(text), &out))
		return out.Revision, text
	}
	place := func(key, extra string) string {
		t.Helper()
		revision, _ := quote(extra)
		var out map[string]string
		must(json.Unmarshal([]byte(expect(buyer, "POST", checkout, key, order(extra, revision), 201)), &out))
		return out["order_id"]
	}
	// refused proves that a refusal leaves no order, stock, payment or event.
	rows := func() (n int) {
		t.Helper()
		must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.orders WHERE store_id=$1)+(SELECT count(*) FROM tezroq.reservations WHERE store_id=$1)
 +(SELECT count(*) FROM tezroq.payment_attempts WHERE store_id=$1)+(SELECT count(*) FROM tezroq.payments WHERE store_id=$1)+(SELECT count(*) FROM tezroq.outbox WHERE store_id=$1)`, shop).Scan(&n))
		return n
	}
	refused := func(key, extra, revision, code string) {
		t.Helper()
		before := rows()
		expect(buyer, "POST", checkout, key, order(extra, revision), 409, code)
		if after := rows(); after != before {
			t.Fatalf("%s: a refused checkout wrote %d rows", key, after-before)
		}
	}
	terms := func(version int, terms string) string {
		return fmt.Sprintf(`{"expected_version":%d,"terms":%s}`, version, terms)
	}
	version := func(n int) string { return fmt.Sprintf(`{"expected_version":%d}`, n) }
	const delivery = `,"delivery":{"address":"Chilonzor 9"}`

	// A store without a policy keeps the default. Only cash is ready (A29).
	expect(owner, "GET", read, "", "", 200, `"version":0`, `"active":null`, `"draft":null`)
	expect(caller{}, "GET", "shop/shart", "", "", 200, `"sales_path":"direct"`)
	revision, text := quote("", `"type":"cash"`, `"name":"Naqd pul"`, `"price_minor":"0"`, `"currency":"UZS"`, `"required_fields":[]`, `"expires_at":null`)
	absent(text, "click", "transfer", "secret", "merchant")

	// D03: options of another store and options that are off.
	cash := options(shop, "cash", "pickup")
	refused("foreign", options(foreign, "cash", "pickup"), revision, "FULFILLMENT_UNAVAILABLE")
	refused("foreign-payment", strings.Replace(cash, policy.OptionID(shop, "payment", "cash"), policy.OptionID(foreign, "payment", "cash"), 1), revision, "PAYMENT_METHOD_UNAVAILABLE")
	refused("click", options(shop, "click", "pickup"), revision, "PAYMENT_METHOD_UNAVAILABLE")
	refused("transfer", options(shop, "transfer", "pickup"), revision, "PAYMENT_METHOD_UNAVAILABLE")
	refused("no-delivery", options(shop, "cash", "delivery")+delivery, revision, "FULFILLMENT_UNAVAILABLE")
	expect(buyer, "POST", preview, "", order(options(foreign, "cash", "pickup"), ""), 409, "FULFILLMENT_UNAVAILABLE")
	expect(buyer, "POST", checkout, "none", order("", revision), 422, "fulfillment_option_id")
	refused("price-only", cash, strings.Split(revision, ".")[0], "SALES_TERMS_CHANGED")
	// Read the rate revision, then configure it through the authorized seller API.
	ratePath := read + "/v2/delivery-rate"
	revisionOfRate := func() string {
		var response struct {
			Choices struct {
				Rate struct {
					Revision string `json:"revision"`
				} `json:"delivery_rate"`
			} `json:"choices"`
		}
		must(json.Unmarshal([]byte(expect(owner, "GET", read+"/v2", "", "", 200)), &response))
		if len(response.Choices.Rate.Revision) != 64 {
			t.Fatal("missing delivery rate revision")
		}
		return response.Choices.Rate.Revision
	}
	rateBody := func(rev, amount string) string {
		return fmt.Sprintf(`{"expected_revision":%q,"amount_minor":%q}`, rev, amount)
	}
	absent(expect(owner, "GET", read, "", "", 200), "delivery_rate")
	firstRate := revisionOfRate()
	expect(seller, "PUT", ratePath, "", rateBody(firstRate, "1500000"), 403)
	expect(stranger, "PUT", ratePath, "", rateBody(firstRate, "1500000"), 404)
	expect(owner, "PUT", ratePath, "", rateBody(firstRate, "-1"), 422)
	expect(owner, "PUT", ratePath, "", rateBody(firstRate, "0"), 200, `"amount_minor":"0"`)
	expect(owner, "PUT", ratePath, "", rateBody(firstRate, "0"), 200, `"amount_minor":"0"`)
	expect(owner, "PUT", ratePath, "", rateBody(firstRate, "1500000"), 409, "STALE_DELIVERY_RATE")
	expect(owner, "PUT", ratePath, "", rateBody(revisionOfRate(), "1500000"), 200, `"amount_minor":"1500000"`)

	expect(buyer, "POST", preview, "", order(cash+delivery, ""), 422, `"path":"delivery"`)

	// B04: an old product with the price zero is not for sale either.
	exec(`UPDATE tezroq.variants SET price_minor=0 WHERE id=$1`, variant)
	expect(buyer, "POST", preview, "", order("", ""), 409, "PRODUCT_UNAVAILABLE")
	refused("free", cash, revision, "PRODUCT_UNAVAILABLE")
	exec(`UPDATE tezroq.variants SET price_minor=45000000 WHERE id=$1`, variant)

	// Roles and tenants.
	const pickup = `{"path":"direct","consultation":false,"pickup":true,"delivery":false,"payments":[{"method":"cash","timing":"receipt","percent":null,"amount_minor":null,"fulfillments":["pickup"]}]}`
	expect(seller, "GET", read, "", "", 200)
	for _, c := range []caller{seller, finance} {
		expect(c, "PUT", draft, "", terms(0, pickup), 403, "FORBIDDEN")
		expect(c, "POST", activate, "", version(0), 403, "FORBIDDEN")
	}
	expect(stranger, "GET", read, "", "", 404)
	expect(stranger, "PUT", draft, "", terms(0, pickup), 404)
	expect(buyer, "GET", read, "", "", 401)

	// An incomplete draft is saved with its issues, and it changes no sale.
	expect(owner, "PUT", draft, "", terms(0, `{"path":"barter"}`), 422, `"path":"terms.path"`)
	expect(owner, "PUT", draft, "", terms(0, `{"payments":[{"method":"barter","timing":"full"}]}`), 422, `terms.payments[0].method`)
	expect(owner, "PUT", draft, "", `{"terms":{}}`, 422, "expected_version")
	expect(owner, "PUT", draft, "", `{"expected_version":0,"terms":{},"actor":"x"}`, 400)
	expect(owner, "POST", activate, "", version(0), 409, "STALE_CONFIG")
	codes := make(chan int, 2)
	for range 2 {
		go func() { codes <- call(owner, "PUT", draft, "", terms(0, `{}`)).Code }()
	}
	if a, b := <-codes, <-codes; a+b != 200+409 {
		t.Fatalf("parallel drafts got %d and %d", a, b)
	}
	expect(owner, "GET", read, "", "", 200, `"active":null`, "PATH_REQUIRED", "FULFILLMENT_REQUIRED")
	expect(owner, "POST", activate, "", version(1), 422, "POLICY_NOT_READY", "PATH_REQUIRED", `"path":"terms.path"`)
	place("before-policy", cash)

	// Cash and pickup from the policy to the completed order.
	expect(owner, "PUT", draft, "", terms(0, pickup), 409, "STALE_CONFIG")
	expect(owner, "PUT", draft, "", terms(1, pickup), 200, `"version":2`, `"issues":[{"code":"PICKUP_POINT_REQUIRED","path":"terms.pickup"}]`)
	expect(owner, "POST", activate, "", version(2), 422, "PICKUP_POINT_REQUIRED")
	point := func(version int, address string) string {
		return fmt.Sprintf(`{"expected_version":%d,"schema_version":1,"layers":{"storefront":{"color":"#b83a14","open":true,"require_name":true,"require_phone":true,"pickup_address":"%s","pickup_hours":"10:00–19:00"}}}`, version, address)
	}
	expect(owner, "PATCH", seat+"/settings", "", point(0, `a\nb`), 422, "INVALID_CONFIG")
	expect(owner, "PATCH", seat+"/settings", "", point(0, "Chilonzor 5"), 200, `"pickup_address":"Chilonzor 5"`, `"pickup_hours":"10:00–19:00"`)
	expect(owner, "PATCH", seat+"/settings", "", point(1, ""), 422, "pickup_address")
	expect(owner, "GET", read, "", "", 200, `"version":2`, `"issues":[]`)
	old, _ := quote(cash)
	expect(owner, "POST", activate, "", version(2), 200, `"draft":null`, `"version":2`)
	expect(owner, "POST", activate, "", version(2), 200, `"draft":null`)
	refused("old-policy", cash, old, "SALES_TERMS_CHANGED")
	// A02: pickup alone asks for no address and offers no delivery.
	absent(expect(caller{}, "GET", "shop/shart", "", "", 200, `"type":"pickup"`, `"required_fields":[]`, `"pickup_point":{"address":"Chilonzor 5","hours":"10:00–19:00"}`), `"type":"delivery"`)
	refused("policy-delivery", options(shop, "cash", "delivery")+delivery, old, "FULFILLMENT_UNAVAILABLE")
	id := place("cash", cash)
	var method, snapshot string
	var advance int64
	must(admin.QueryRow(ctx, `SELECT payment_method,payment_snapshot::text,required_advance FROM tezroq.orders WHERE id=$1`, id).Scan(&method, &snapshot, &advance))
	if method != "cash" || advance != 0 || !strings.Contains(snapshot, policy.OptionID(shop, "payment", "cash")) || !strings.Contains(snapshot, `"policy_version": 2`) || !strings.Contains(snapshot, `"timing": "receipt"`) {
		t.Fatalf("the order keeps %s, %d, %s", method, advance, snapshot)
	}
	move := func(status string, version, want int) {
		t.Helper()
		expect(owner, "POST", seat+"/orders/"+id+"/transitions", "cash-"+status, fmt.Sprintf(`{"expected_version":%d,"status":"%s","reason":"ok"}`, version, status), want)
	}
	move("confirmed", 1, 200)
	move("processing", 2, 200)
	move("ready", 3, 200)
	expect(owner, "POST", seat+"/orders/"+id+"/payments", "cash-paid", `{"amount_minor":"45000000","currency":"UZS","method":"cash","reference":"kassa","confirmed":true}`, 201)
	move("handed_over", 4, 200)
	move("completed", 5, 200)
	expect(buyer, "GET", "shop/shart/me/orders/"+id, "", "", 200, `"status":"completed"`, `"method":"cash"`, `"status":"paid"`)

	// A04: the terms do not fit the methods. The active version keeps working.
	bad := `{"path":"direct","consultation":false,"pickup":true,"delivery":true,"payments":[
 {"method":"cash","timing":"advance","percent":30,"amount_minor":null,"fulfillments":["pickup"]},
 {"method":"transfer","timing":"full","percent":null,"amount_minor":null,"fulfillments":["pickup"]},
 {"method":"click","timing":"full","percent":null,"amount_minor":null,"fulfillments":["pickup"]}]}`
	issues := []string{"TIMING_NOT_SUPPORTED", "INCOMPLETE_DETAILS", "PROVIDER_UNAVAILABLE", "PAYMENT_REQUIRED"}
	expect(owner, "PUT", draft, "", terms(2, bad), 200, append(issues, `"version":3`)...)
	expect(owner, "POST", activate, "", version(3), 422, append(issues, "POLICY_NOT_READY")...)
	expect(owner, "GET", read, "", "", 200, `"active":{"version":2`, `"draft":{"version":3`)
	place("still-active", cash)

	// A cart holds nothing. Only the confirmation of the buyer writes.
	empty := rows()
	quote(cash)
	old, _ = quote(cash, `"pickup_point":{"address":"Chilonzor 5","hours":"10:00–19:00"}`)
	if n := rows(); n != empty {
		t.Fatalf("a cart wrote %d rows", n-empty)
	}

	// A new pickup point or price needs a new confirmation. The order that
	// exists keeps the point and the total that the buyer confirmed.
	expect(owner, "PATCH", seat+"/settings", "", point(1, "Yunusobod 7"), 200)
	refused("old-point", cash, old, "SALES_TERMS_CHANGED")
	old, _ = quote(cash, `"address":"Yunusobod 7"`)
	exec(`UPDATE tezroq.variants SET price_minor=46000000 WHERE id=$1`, variant)
	refused("old-price", cash, old, "PRICE_CHANGED")
	quote(cash, `"total_minor":"46000000"`)
	moved := place("new-terms", cash)
	exec(`UPDATE tezroq.variants SET price_minor=45000000 WHERE id=$1`, variant)
	expect(buyer, "GET", "shop/shart/me/orders/"+moved, "", "", 200, `"address":"Yunusobod 7"`, `"total_minor":"46000000"`)
	absent(expect(buyer, "GET", "shop/shart/me/orders/"+id, "", "", 200, `"pickup_point":{"hours":"10:00–19:00","address":"Chilonzor 5"}`, `"total_minor":"45000000"`, `"delivery":false`, `"delivery_minor":"0"`, `"location":null`), "Yunusobod")

	// A variant that is not active cannot be sold, and it keeps its orders.
	old, _ = quote(cash)
	exec(`UPDATE tezroq.variants SET active=false WHERE id=$1`, variant)
	expect(buyer, "POST", preview, "", order(cash, ""), 409, "PRODUCT_UNAVAILABLE")
	refused("inactive", cash, old, "PRODUCT_UNAVAILABLE")
	exec(`UPDATE tezroq.variants SET active=true WHERE id=$1`, variant)

	// An advance by transfer, and full payment for delivery.
	exec(`INSERT INTO tezroq.payment_methods(organization_id,store_id,method,enabled,kind,holder,account,confirmed_at,confirmed_by)
 VALUES ($1,$2,'transfer',true,'card','ALI VALIYEV','0000111122223333',now(),$3)`, org, shop, users["owner"])
	mixed := `{"path":"direct","consultation":true,"pickup":true,"delivery":true,"payments":[
 {"method":"cash","timing":"receipt","percent":null,"amount_minor":null,"fulfillments":["pickup"]},
 {"method":"transfer","timing":"advance","percent":30,"amount_minor":null,"fulfillments":["pickup"]},
 {"method":"transfer","timing":"full","percent":null,"amount_minor":null,"fulfillments":["delivery"]}]}`
	expect(owner, "PUT", draft, "", terms(3, strings.Replace(mixed, `"delivery"]`, `"pickup"]`, 1)), 200, "DUPLICATE_RULE", "PAYMENT_REQUIRED")
	expect(owner, "PUT", draft, "", terms(4, mixed), 200, `"issues":[]`)
	expect(owner, "POST", activate, "", version(4), 409, "STALE_CONFIG")
	expect(owner, "POST", activate, "", version(5), 200, `"active":{"version":5`)
	expect(caller{}, "GET", "shop/shart", "", "", 200, `"consultation":true`, `"type":"delivery"`, `"price_minor":"1500000"`)
	_, text = quote(cash, `"type":"cash"`, `"due_minor":"0"`, `"type":"transfer"`, `"due_minor":"13500000"`, "•••• 3333")
	absent(text, "0000111122223333")
	_, text = quote(options(shop, "transfer", "delivery")+delivery, `"due_minor":"46500000"`, `"total_minor":"46500000"`)
	absent(text, `"type":"cash"`)
	revision, _ = quote(options(shop, "transfer", "delivery") + delivery)
	refused("cash-delivery", options(shop, "cash", "delivery")+delivery, revision, "PAYMENT_METHOD_UNAVAILABLE")
	// C04: a changed tariff must reprice the same basket before consent.
	oldTariff := revision
	expect(owner, "PUT", ratePath, "", rateBody(revisionOfRate(), "2500000"), 200, `"amount_minor":"2500000"`)
	refused("expired-delivery-tariff", options(shop, "transfer", "delivery")+delivery, oldTariff, "PRICE_CHANGED")
	newTariff, _ := quote(options(shop, "transfer", "delivery")+delivery, `"total_minor":"47500000"`, `"due_minor":"47500000"`)
	if newTariff == oldTariff {
		t.Fatal("changed delivery tariff did not change pricing revision")
	}
	// Changing an address to a different priced zone is also a different price.
	exec(`UPDATE tezroq.stores SET delivery_rates='{"Flat":0,"Zones":{"Samarqand":1500000,"Buxoro":3000000}}' WHERE id=$1`, shop)
	expect(owner, "PUT", ratePath, "", rateBody(revisionOfRate(), "1000000"), 409, "ADVANCED_DELIVERY_RATE")
	sam := options(shop, "transfer", "delivery") + `,"delivery":{"address":"Samarqand 9","zone":"Samarqand"}`
	bux := options(shop, "transfer", "delivery") + `,"delivery":{"address":"Buxoro 12","zone":"Buxoro"}`
	samRev, _ := quote(sam, `"total_minor":"46500000"`)
	refused("changed-delivery-zone", bux, samRev, "PRICE_CHANGED")
	quote(bux, `"total_minor":"48000000"`, `"due_minor":"48000000"`)
	expect(buyer, "POST", preview, "", order(options(shop, "transfer", "delivery")+`,"delivery":{"address":"Noma’lum","zone":"No zone"}`, ""), 422)
	exec(`UPDATE tezroq.stores SET delivery_rates='{"Flat":1500000}' WHERE id=$1`, shop)
	sent := place("delivered", options(shop, "transfer", "delivery")+delivery)
	expect(buyer, "GET", "shop/shart/me/orders/"+sent, "", "", 200, `"delivery":true`, `"pickup_point":null`)
	id = place("advance", options(shop, "transfer", "pickup"))
	must(admin.QueryRow(ctx, `SELECT required_advance FROM tezroq.orders WHERE id=$1`, id).Scan(&advance))
	if advance != 13500000 {
		t.Fatalf("the advance is %d", advance)
	}
	move("confirmed", 1, 409)

	// Staff can select the same options or sell without them.
	basket := func(extra string) string {
		return `{"lines":[{"id":"a","item":{"variantid":"` + variant + `","unit":"pcs","quantity":"1"}}],"warehouse":"` + warehouse + `","contact":"Ali"` + extra + `}`
	}
	text = expect(owner, "POST", seat+"/checkout/preview", "", basket(""), 200, `"payment_options":[`, `"fulfillment_options":[`, `"due_minor":"13500000"`)
	var staff struct {
		Revision string `json:"pricing_revision"`
		Settings int64  `json:"settings_version"`
	}
	must(json.Unmarshal([]byte(text), &staff))
	accepted := fmt.Sprintf(`,"pricing_revision":"%s","settings_version":%d`, staff.Revision, staff.Settings)
	before := rows()
	expect(owner, "POST", seat+"/checkout", "staff-foreign", basket(accepted+options(foreign, "cash", "pickup")), 409, "FULFILLMENT_UNAVAILABLE")
	expect(owner, "POST", seat+"/checkout", "staff-click", basket(accepted+options(shop, "click", "pickup")), 409, "PAYMENT_METHOD_UNAVAILABLE")
	expect(owner, "POST", seat+"/checkout", "staff-old", basket(accepted+`,"payment_method":"cash"`), 422)
	if rows() != before {
		t.Fatal("a refused sale of the staff wrote rows")
	}
	var sold map[string]string
	must(json.Unmarshal([]byte(expect(owner, "POST", seat+"/checkout", "staff-cash", basket(accepted+cash), 201)), &sold))
	expect(owner, "GET", seat+"/orders/"+sold["order_id"], "", "", 200, `"method":"cash"`)
	expect(owner, "POST", seat+"/checkout", "staff-plain", basket(accepted), 201)

	// A store that sells by a quote takes no direct order from a buyer.
	revision, _ = quote(cash)
	expect(owner, "PUT", draft, "", terms(5, `{"path":"quote"}`), 200, "CONSULTATION_REQUIRED")
	expect(owner, "POST", activate, "", version(6), 422, "CONSULTATION_REQUIRED")
	expect(owner, "PUT", draft, "", terms(6, `{"path":"quote","consultation":true}`), 200, `"issues":[]`)
	expect(owner, "POST", activate, "", version(7), 200)
	expect(caller{}, "GET", "shop/shart", "", "", 200, `"sales_path":"quote"`, `"fulfillment_options":[]`)
	expect(buyer, "POST", preview, "", order("", ""), 409, "QUOTE_REQUIRED")
	refused("quote", cash, revision, "QUOTE_REQUIRED")

	// The database keeps activated terms, and no other tenant sees them.
	var denied *pgconn.PgError
	for _, sql := range []string{`UPDATE tezroq.sales_policies SET terms='{}'`, `DELETE FROM tezroq.sales_policies`, `UPDATE tezroq.orders SET pickup_point=NULL`,
		`INSERT INTO tezroq.sales_policies(organization_id,store_id,version,terms,actor_id,activated_at) VALUES ('` + org + `','` + shop + `',9,'{}','` + users["owner"] + `',now())`} {
		if _, err = pool.Exec(ctx, sql); !errors.As(err, &denied) || denied.Code != "42501" {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, users["owner"], org, shop); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE tezroq.sales_policies SET activated_at=now() WHERE activated_at IS NOT NULL`)
		if err == nil && tag.RowsAffected() != 0 {
			err = errors.New("an activated version was activated again")
		}
		return err
	}))
	var visible, trail int
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, users["stranger"], other, foreign); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT count(*) FROM tezroq.sales_policies`).Scan(&visible)
	}))
	must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.audit_log WHERE store_id=$1 AND resource='sales_policies'`, shop).Scan(&trail))
	if visible != 0 || trail != 7+3 {
		t.Fatalf("another tenant sees %d versions, the audit log has %d entries", visible, trail)
	}
	// A01/B08: only delivery enabled, no pickup or GPS requirements.
	deliveryOnly := `{"path":"direct","consultation":false,"pickup":false,"delivery":true,"payments":[{"method":"transfer","timing":"full","fulfillments":["delivery"]}]}`
	expect(owner, "PUT", draft, "", terms(7, deliveryOnly), 200, `"issues":[]`)
	expect(owner, "POST", activate, "", version(8), 200)
	absent(expect(caller{}, "GET", "shop/shart", "", "", 200, `"type":"delivery"`), `"type":"pickup"`)
	deliveryRev, _ := quote(options(shop, "transfer", "delivery")+delivery, `"total_minor":"46500000"`)
	refused("forced-pickup", options(shop, "transfer", "pickup"), deliveryRev, "FULFILLMENT_UNAVAILABLE")
	// Missing flat price or empty zones are not a free delivery promise.
	for i, raw := range []string{`{"FreeFrom":10000000}`, `{"Flat":null}`, `{"Zones":{}}`} {
		exec(`UPDATE tezroq.stores SET delivery_rates=$2::jsonb WHERE id=$1`, shop, raw)
		expect(caller{}, "GET", "shop/shart", "", "", 200, `"fulfillment_options":[]`)
		refused(fmt.Sprintf("unknown-tariff-%d", i), options(shop, "transfer", "delivery")+delivery, deliveryRev, "FULFILLMENT_UNAVAILABLE")
	}
	expect(owner, "PUT", ratePath, "", rateBody(revisionOfRate(), "0"), 200, `"amount_minor":"0"`)
	expect(caller{}, "GET", "shop/shart", "", "", 200, `"type":"delivery"`, `"price_minor":"0"`)
	quote(options(shop, "transfer", "delivery")+delivery, `"total_minor":"45000000"`)

	// D12/A19/C11/D13/A27: real COD courier lifecycle and stock/cash custody.
	cod := `{"path":"direct","consultation":false,"pickup":false,"delivery":true,"payments":[{"method":"cash","timing":"receipt","fulfillments":["delivery"]}]}`
	expect(owner, "PUT", draft, "", terms(8, cod), 200, `"issues":[]`)
	expect(owner, "POST", activate, "", version(9), 200)
	c1, c2, cross := caller{cookie: "policy-courier"}, caller{cookie: "policy-courier2"}, caller{cookie: "policy-foreigncourier"}
	ready := func(k string, quantity string) string {
		extra := options(shop, "cash", "delivery") + delivery
		body := func(rev string) string {
			return strings.Replace(order(extra, rev), `"quantity":"1"`, `"quantity":"`+quantity+`"`, 1)
		}
		var quoted map[string]any
		must(json.Unmarshal([]byte(expect(buyer, "POST", preview, "", body(""), 200)), &quoted))
		var placed map[string]string
		must(json.Unmarshal([]byte(expect(buyer, "POST", checkout, k, body(quoted["pricing_revision"].(string)), 201)), &placed))
		id := placed["order_id"]
		for i, status := range []string{"confirmed", "processing", "ready"} {
			expect(owner, "POST", seat+"/orders/"+id+"/transitions", k+status, fmt.Sprintf(`{"expected_version":%d,"status":"%s","reason":"test"}`, i+1, status), 200)
		}
		return id
	}
	action := func(c caller, id, k, action string, v int, extra string, status int) {
		t.Helper()
		expect(c, "POST", seat+"/deliveries/"+id+"/actions", k, fmt.Sprintf(`{"action":"%s","expected_version":%d,"reason":"test"%s}`, action, v, extra), status)
	}
	assign := func(user string, auth bool) string {
		return fmt.Sprintf(`,"assignee":"%s","cash_authorized":%t`, users[user], auth)
	}
	stock := func(id string, consumed int) {
		t.Helper()
		var n int
		must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.stock_movements m JOIN tezroq.reservation_items ri ON m.request_key='order/'||ri.movement_id JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.reservation_id)=(ri.organization_id,ri.store_id,ri.reservation_id) WHERE o.id=$1 AND m.kind='handover'`, id).Scan(&n))
		if n != consumed {
			t.Fatalf("handover count %d want %d", n, consumed)
		}
	}
	shipment := ready("courier-order", "1")
	action(owner, shipment, "unauthorized-cod", "assign", 4, assign("courier", false), 409)
	action(owner, shipment, "foreign-assignment", "assign", 4, assign("foreigncourier", true), 422)
	action(owner, shipment, "assign1", "assign", 4, assign("courier", true), 200)
	stock(shipment, 0)
	expect(c1, "GET", seat+"/deliveries/"+shipment+"/contact", "", "", 200, "Chilonzor 9")
	action(owner, shipment, "assign2", "assign", 5, assign("courier2", true), 200)
	expect(c1, "GET", seat+"/deliveries/"+shipment+"/contact", "", "", 404)
	expect(cross, "GET", seat+"/deliveries/"+shipment+"/contact", "", "", 404)
	expect(c2, "GET", seat+"/deliveries/"+shipment+"/contact", "", "", 200, "Chilonzor 9")
	action(c1, shipment, "old-courier", "deliver", 6, "", 404)
	action(owner, shipment, "dispatch", "dispatch", 6, "", 200)
	action(owner, shipment, "dispatch", "dispatch", 6, "", 200)
	stock(shipment, 1)
	action(owner, shipment, "in-road-assign", "assign", 7, assign("courier", true), 200)
	stock(shipment, 1)
	expect(c2, "GET", seat+"/deliveries/"+shipment+"/contact", "", "", 404)
	absent(expect(c2, "GET", seat+"/deliveries", "", "", 200), shipment)
	expect(c1, "GET", seat+"/deliveries/"+shipment+"/contact", "", "", 200, "Chilonzor 9", `"cash_due_minor":"45000000"`)
	action(c2, shipment, "in-road-old", "deliver", 8, "", 404)
	expect(buyer, "GET", "shop/shart/me/orders/"+shipment, "", "", 200, `"delivery_status":"on_road"`)
	action(c1, shipment, "delivered", "deliver", 8, "", 200)
	action(c1, shipment, "delivered", "deliver", 8, "", 200)
	absent(expect(buyer, "GET", "shop/shart/me/orders/"+shipment, "", "", 200, `"delivery_status":"delivered"`), users["courier"], "cash_authorized", "courier_cash")
	stock(shipment, 1)
	absent(expect(c1, "GET", seat+"/deliveries/"+shipment+"/contact", "", "", 200, `"cash_due_minor":"45000000"`), "Chilonzor 9")
	action(c1, shipment, "overpayment", "collect_cash", 9, `,"amount_minor":45000001`, 409)
	action(c1, shipment, "cash", "collect_cash", 9, `,"amount_minor":10000000`, 200)
	action(c1, shipment, "cash", "collect_cash", 9, `,"amount_minor":10000000`, 200)
	expect(c1, "GET", seat+"/deliveries/"+shipment+"/contact", "", "", 200, `"cash_due_minor":"35000000"`)
	action(c1, shipment, "new-key-overpayment", "collect_cash", 10, `,"amount_minor":35000001`, 409)
	action(c1, shipment, "cash-balance", "collect_cash", 10, `,"amount_minor":35000000`, 200)
	action(c1, shipment, "cash-balance", "collect_cash", 10, `,"amount_minor":35000000`, 200)
	action(c1, shipment, "no-remaining", "collect_cash", 11, `,"amount_minor":1`, 409)
	var paymentIDs []string
	must(admin.QueryRow(ctx, `SELECT array_agg(payment_id::text ORDER BY collected_at,payment_id) FROM tezroq.courier_cash WHERE order_id=$1`, shipment).Scan(&paymentIDs))
	if len(paymentIDs) != 2 {
		t.Fatal("expected two actual partial receipts")
	}
	action(c1, shipment, "no-cashier", "settle_cash", 11, `,"payment_id":"`+paymentIDs[0]+`"`, 403)
	expect(owner, "POST", seat+"/orders/"+shipment+"/transitions", "done-courier", `{"status":"completed","expected_version":11,"reason":"test"}`, 200)
	action(finance, shipment, "settlement", "settle_cash", 12, `,"payment_id":"`+paymentIDs[0]+`"`, 200)
	action(finance, shipment, "settlement", "settle_cash", 12, `,"payment_id":"`+paymentIDs[0]+`"`, 200)
	action(finance, shipment, "settlement-balance", "settle_cash", 13, `,"payment_id":"`+paymentIDs[1]+`"`, 200)
	action(finance, shipment, "new-settlement", "settle_cash", 14, `,"payment_id":"`+paymentIDs[0]+`"`, 409)
	stock(shipment, 1)
	var paidOnce bool
	must(admin.QueryRow(ctx, `SELECT count(*)=2 AND sum(p.amount_minor)=45000000 AND bool_and(c.settled_at IS NOT NULL) FROM tezroq.payments p JOIN tezroq.courier_cash c ON (c.organization_id,c.store_id,c.payment_id)=(p.organization_id,p.store_id,p.id) WHERE p.order_id=$1`, shipment).Scan(&paidOnce))
	if !paidOnce {
		t.Fatal("cash collected or settled twice")
	}
	var journalOnce bool
	must(admin.QueryRow(ctx, `SELECT count(*) FILTER(WHERE kind='receipt')=2 AND sum(amount_minor) FILTER(WHERE kind='receipt')=45000000 AND sum(amount_minor) FILTER(WHERE kind='handover')=45000000 FROM tezroq.journal_entries WHERE order_id=$1`, shipment).Scan(&journalOnce))
	if !journalOnce {
		t.Fatal("delivery/custody duplicated income")
	}

	failed := ready("failed-shipment", "2")
	action(owner, failed, "fail-assign", "assign", 4, assign("courier", true), 200)
	action(owner, failed, "fail-dispatch", "dispatch", 5, "", 200)
	action(c1, failed, "fail", "fail", 6, "", 200)
	expect(owner, "POST", seat+"/orders/"+failed+"/transitions", "cancel-failed", `{"status":"cancelled","expected_version":7,"reason":"test"}`, 200)
	absent(expect(c1, "GET", seat+"/deliveries/"+failed+"/contact", "", "", 200, `"status":"failed"`), "Chilonzor 9")
	expect(c1, "GET", seat+"/deliveries", "", "", 200, failed)
	action(c1, failed, "back", "returning", 8, "", 200)
	stock(failed, 1)
	var physical string
	must(admin.QueryRow(ctx, `SELECT trim_scale(on_hand)::text FROM tezroq.stock_balances WHERE store_id=$1 AND variant_id=$2 AND warehouse_id=$3`, shop, variant, warehouse).Scan(&physical))
	var ret map[string]any
	must(json.Unmarshal([]byte(expect(owner, "POST", seat+"/orders/"+failed+"/returns", "return-approval", `{"line_no":1,"quantity":"1","reason":"not delivered"}`, 200)), &ret))
	var still string
	must(admin.QueryRow(ctx, `SELECT trim_scale(on_hand)::text FROM tezroq.stock_balances WHERE store_id=$1 AND variant_id=$2 AND warehouse_id=$3`, shop, variant, warehouse).Scan(&still))
	if still != physical {
		t.Fatal("approval restored stock before physical check")
	}
	expect(owner, "POST", seat+"/orders/"+failed+"/returns/"+ret["return_id"].(string)+"/receive", "return-received", `{"warehouse_id":"`+warehouse+`","good_quantity":"1"}`, 200)
	var returned bool
	must(admin.QueryRow(ctx, `SELECT status='returned' FROM tezroq.courier_fulfillments WHERE order_id=$1`, failed).Scan(&returned))
	if returned {
		t.Fatal("partially returned shipment closed")
	}
	must(json.Unmarshal([]byte(expect(owner, "POST", seat+"/orders/"+failed+"/returns", "return-damaged", `{"line_no":1,"quantity":"1","reason":"damaged return"}`, 200)), &ret))
	expect(owner, "POST", seat+"/orders/"+failed+"/returns/"+ret["return_id"].(string)+"/receive", "damaged-received", `{"warehouse_id":"`+warehouse+`","good_quantity":"0"}`, 200)
	must(admin.QueryRow(ctx, `SELECT status='returned' FROM tezroq.courier_fulfillments WHERE order_id=$1`, failed).Scan(&returned))
	if !returned {
		t.Fatal("all physically checked items did not close return")
	}
	expect(c1, "GET", seat+"/deliveries/"+failed+"/contact", "", "", 404)
	absent(expect(c1, "GET", seat+"/deliveries", "", "", 200), failed)
	must(admin.QueryRow(ctx, `SELECT (on_hand=$4::numeric+1) FROM tezroq.stock_balances WHERE store_id=$1 AND variant_id=$2 AND warehouse_id=$3`, shop, variant, warehouse, physical).Scan(&returned))
	if !returned {
		t.Fatal("checked good unit did not return to stock")
	}
	must(admin.QueryRow(ctx, `SELECT NOT EXISTS(SELECT FROM tezroq.order_handovers WHERE order_id=$1) AND NOT EXISTS(SELECT FROM tezroq.payments WHERE order_id=$1)`, failed).Scan(&returned))
	if !returned {
		t.Fatal("failed delivery recorded income or customer handover")
	}

	// A26: independent counters: +10 inquiries, +3 orders, +2 payments.
	// The existing store has historical orders; compare same-day deltas.
	dash := func(c caller) map[string]any {
		var v map[string]any
		must(json.Unmarshal([]byte(expect(c, "GET", seat+"/dashboard", "", "", 200)), &v))
		return v
	}
	today := func() map[string]any { return dash(owner)["trend"].([]any)[0].(map[string]any) }
	base := today()
	for i := 0; i < 9; i++ {
		exec(`INSERT INTO tezroq.quotes(organization_id,store_id,warehouse_id,contact,request,actor_id) VALUES($1,$2,$3,'fixture','request',$4)`, org, shop, warehouse, users["owner"])
	}
	var conv, inquiry string
	must(admin.QueryRow(ctx, `INSERT INTO tezroq.chat_conversations(organization_id,store_id,telegram_id,telegram_name,last_seq,unread) VALUES($1,$2,'7401','fixture',1,1) RETURNING id::text`, org, shop).Scan(&conv))
	must(admin.QueryRow(ctx, `INSERT INTO tezroq.chat_messages(organization_id,store_id,conversation_id,seq,direction,bot_id,telegram_id,body,status,inquiry_key,inquiry_hash,inquiry_cart) VALUES($1,$2,$3,1,'in',1,'7401','fixture inquiry','received','dashboard-inquiry',decode(repeat('ab',32),'hex'),'[]') RETURNING id::text`, org, shop, conv).Scan(&inquiry))
	exec(`INSERT INTO tezroq.quotes(organization_id,store_id,warehouse_id,contact,request,actor_id,inquiry_id,buyer_telegram) VALUES($1,$2,$3,'fixture','same inquiry',$4,$5,'7401')`, org, shop, warehouse, users["owner"], inquiry)
	ids := []string{}
	for i := 0; i < 3; i++ {
		ids = append(ids, place(fmt.Sprintf("work-counter-%d", i), options(shop, "cash", "delivery")+delivery))
	}
	for i := 0; i < 2; i++ {
		expect(owner, "POST", seat+"/orders/"+ids[i]+"/payments", fmt.Sprintf("work-pay-%d", i), fmt.Sprintf(`{"amount_minor":"45000000","currency":"UZS","method":"cash","reference":"work-cash-%d","confirmed":true}`, i), 201)
	}
	after := today()
	diff := func(key string, want int64) {
		old, e := strconv.ParseInt(base[key].(string), 10, 64)
		must(e)
		now, e := strconv.ParseInt(after[key].(string), 10, 64)
		must(e)
		if now-old != want {
			t.Fatalf("dashboard %s increased %d want %d", key, now-old, want)
		}
	}
	diff("inquiries", 10)
	diff("orders", 3)
	diff("order_value_minor", 135000000)
	diff("payment_count", 2)
	diff("net_receipts_minor", 90000000)
	var report map[string]any
	must(json.Unmarshal([]byte(expect(owner, "GET", seat+"/reports/sales?day="+after["day"].(string), "", "", 200)), &report))
	for _, k := range []string{"inquiries", "orders", "payment_count", "order_value_minor"} {
		if fmt.Sprint(report[k]) != after[k] {
			t.Fatalf("report %s=%v differs from dashboard %v", k, report[k], after[k])
		}
	}
	gross, e := strconv.ParseInt(report["receipts_minor"].(string), 10, 64)
	must(e)
	refunded, e := strconv.ParseInt(report["refunds_minor"].(string), 10, 64)
	must(e)
	if strconv.FormatInt(gross-refunded, 10) != after["net_receipts_minor"] {
		t.Fatal("net receipt report differs")
	}
	work := dash(owner)["work"].([]any)
	found := map[string]bool{}
	for _, raw := range work {
		row := raw.(map[string]any)
		if row["kind"] == "confirm" {
			found[row["order_id"].(string)] = true
		}
	}
	if !found[ids[0]] || !found[ids[1]] || !found[ids[2]] {
		t.Fatal("COD orders ready for confirmation missing from work queue")
	}
	// A synthetic second branch keeps all money and inventory facts unchanged.
	// The dashboard must not expose this order to the first-branch seller.
	const secondBranch = "d0000000-0000-4000-8000-0000000e4009"
	exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES($1,$2,$3,'Second branch fixture')`, org, shop, secondBranch)
	exec(`UPDATE tezroq.orders SET branch_id=$2 WHERE id=$1`, ids[2], secondBranch)
	exec(`UPDATE tezroq.reservations SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, ids[1])
	// C14: settings release and restore are new versions, not a rewind of
	// business facts. The actual receipts, completed handovers, partial
	// returns, open obligations and active reservations above are nonempty.
	var activeHolds, actualReceipts, handovers, returns int
	must(admin.QueryRow(ctx, `SELECT
 (SELECT count(*) FROM tezroq.reservations WHERE store_id=$1 AND status='active'),
 (SELECT count(*) FROM tezroq.payments WHERE store_id=$1 AND method<>'fake'),
 (SELECT count(*) FROM tezroq.order_handovers WHERE store_id=$1),
 (SELECT count(*) FROM tezroq.order_returns WHERE store_id=$1)`, shop).Scan(&activeHolds, &actualReceipts, &handovers, &returns))
	if activeHolds == 0 || actualReceipts == 0 || handovers == 0 || returns == 0 {
		t.Fatal("C14 fixture must contain active holds, receipts, handovers and returns")
	}
	facts := func() map[string]string {
		t.Helper()
		out := map[string]string{}
		for _, table := range []string{"orders", "order_history", "reservations", "reservation_items", "stock_balances", "stock_movements", "payment_attempts", "payments", "journal_entries", "refund_holds", "disbursements", "order_handovers", "order_returns", "pickup_fulfillments", "courier_fulfillments", "courier_cash", "production_tasks", "transfer_retry_grants", "buyer_notice_events", "sales_policies"} {
			var hash string
			// Static allowlist of synthetic, tenant-owned tables only.
			must(admin.QueryRow(ctx, fmt.Sprintf(`SELECT md5(coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text)::text,'[]')) FROM tezroq.%s x WHERE store_id IN ($1,$2)`, table), shop, foreign).Scan(&hash))
			out[table] = hash
		}
		return out
	}
	beforeRestore := facts()
	var settingsVersion int64
	must(admin.QueryRow(ctx, `SELECT max(version) FROM tezroq.settings_versions WHERE store_id=$1`, shop).Scan(&settingsVersion))
	var settingsBefore string
	must(admin.QueryRow(ctx, `SELECT layers::text FROM tezroq.settings_versions WHERE store_id=$1 AND version=$2`, shop, settingsVersion).Scan(&settingsBefore))
	expect(owner, "PATCH", seat+"/settings", "", point(int(settingsVersion), "C14 temporary pickup"), 200, "C14 temporary pickup")
	expect(owner, "PATCH", seat+"/settings", "", fmt.Sprintf(`{"expected_version":%d,"schema_version":1,"restore_version":%d}`, settingsVersion+1, settingsVersion), 200)
	var restoredVersion int64
	var settingsRestored string
	must(admin.QueryRow(ctx, `SELECT version,layers::text FROM tezroq.settings_versions WHERE store_id=$1 ORDER BY version DESC LIMIT 1`, shop).Scan(&restoredVersion, &settingsRestored))
	if restoredVersion != settingsVersion+2 || settingsRestored != settingsBefore {
		t.Fatal("C14 restoration did not append the original settings as a new version")
	}
	for table, hash := range facts() {
		if hash != beforeRestore[table] {
			t.Fatalf("C14 config restore rewrote business facts in %s", table)
		}
	}
	t.Logf("C14: restored configuration version %d as %d, %d active holds, %d actual synthetic receipts, %d handovers and %d returns; 20 fact tables unchanged", settingsVersion, restoredVersion, activeHolds, actualReceipts, handovers, returns)

	// D21/B11: no new sales and no active transfer method must not hide
	// open duties. Existing payment method and order snapshots are untouched.
	exec(`UPDATE tezroq.payment_methods SET enabled=false WHERE store_id=$1 AND method='transfer'`, shop)
	exec(`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id) SELECT $1,$2,COALESCE(max(version),0)+1,'paused',$3 FROM tezroq.sales_states WHERE organization_id=$1 AND store_id=$2`, org, shop, users["owner"])
	pausedWork := dash(owner)["work"].([]any)
	var held, payable bool
	for _, raw := range pausedWork {
		row := raw.(map[string]any)
		held = held || row["kind"] == "hold_overdue" && row["order_id"] == ids[1]
		payable = payable || row["kind"] == "confirm" && row["order_id"] == ids[0]
	}
	if !held || !payable {
		t.Fatalf("paused store lost open duties: overdue %v, confirmation %v", held, payable)
	}
	exec(`INSERT INTO tezroq.member_scopes(organization_id,store_id,user_id,branch_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, org, shop, users["seller"], branch)
	restricted := dash(seller)
	if restricted["orders"] != false || restricted["finance"] != false || len(restricted["trend"].([]any)) != 0 {
		t.Fatal("restricted role gained store totals")
	}
	seen := false
	for _, raw := range restricted["work"].([]any) {
		row := raw.(map[string]any)
		if row["order_id"] == ids[0] {
			seen = true
		}
		if row["order_id"] == ids[2] {
			t.Fatal("restricted seller saw another branch")
		}
		if row["kind"] == "cash_settle" || row["kind"] == "refund" || row["kind"] == "receipt" {
			t.Fatal("seller got finance work")
		}
	}
	if !seen {
		t.Fatal("own-branch seller missing order task")
	}
	expect(stranger, "GET", seat+"/dashboard", "", "", 404)

}

func TestSalesPolicyRollback(t *testing.T) {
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
	name := fmt.Sprintf("policy_%d", time.Now().UnixNano())
	must(execOK(admin.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate")))
	defer func() { _, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)") }()
	u, err := url.Parse(dsn)
	must(err)
	u.Path, u.User = "/"+name, url.User(Migrator)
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
	exists := func() (ok bool) {
		t.Helper()
		must(pool.QueryRow(ctx, `SELECT to_regclass('tezroq.sales_policies') IS NOT NULL`).Scan(&ok))
		return ok
	}
	if !exists() {
		t.Fatal("no table after Up")
	}
	if _, err = p.DownTo(ctx, 74); err != nil {
		t.Fatal(err)
	}
	if exists() {
		t.Fatal("the table stays after Down")
	}
	must(Migrate(ctx, pool))
	if !exists() {
		t.Fatal("no table after the second Up")
	}
}
