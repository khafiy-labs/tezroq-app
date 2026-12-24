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
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/pressly/goose/v3"
)

// checkPaymentMethods covers the settings of a store, the methods that checkout
// offers, the terms that an order keeps and the attempts of a buyer. The card
// numbers are synthetic, and no money moves.
func checkPaymentMethods(t *testing.T, dsn string) {
	const (
		org, other         = "10000000-0000-4000-8000-0000000e1001", "10000000-0000-4000-8000-0000000e1002"
		shop, foreign      = "20000000-0000-4000-8000-0000000e1001", "20000000-0000-4000-8000-0000000e1002"
		branch, warehouse  = "d0000000-0000-4000-8000-0000000e1001", "e0000000-0000-4000-8000-0000000e1001"
		token              = "1:test"
		card, newCard      = "0000111122223333", "0000444455556666"
		preview, checkout  = "shop/tolov/checkout/preview", "shop/tolov/checkout"
		history            = "shop/tolov/me/orders"
		settings, transfer = "stores/" + shop + "/payment-methods", "stores/" + shop + "/payment-methods/transfer"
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

	users := map[string]string{}
	for i, role := range []string{"owner", "admin", "finance", "seller", "stranger"} {
		id := fmt.Sprintf("30000000-0000-4000-8000-0000000e100%d", i)
		users[role] = id
		exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,$2)`, id, "pay-"+role+"@example.org")
	}
	for i, id := range []string{org, other} {
		s, slug := []string{shop, foreign}[i], []string{"tolov", "tolov-ikki"}[i]
		exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,$2)`, id, slug)
		exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)`, id, s, slug)
		exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, id, s, branch)
		exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, id, s, branch, warehouse)
	}
	for role, id := range users {
		o, s, r := org, shop, role
		if role == "stranger" {
			o, s, r = other, foreign, "owner"
		}
		exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,$4)`, o, s, id, r)
		h := sha256.Sum256([]byte("pay-" + role))
		exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email',$2,$3,$4)`, h[:], "pay-"+role+"@example.org", o, s)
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
		return inventory.Apply(ctx, tx, users["owner"], org, shop, "pay-receipt", inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: variant, Quantity: "50"})
	}))
	exec(`UPDATE tezroq.variants SET price_minor=45000000 WHERE id=$1`, variant)

	router := chi.NewRouter()
	service := login.Service{DB: pool, Origin: origin, Buyer: func(raw string, now time.Time) (login.Account, []byte) { return integrations.Telegram(token, raw, now) }}
	service.Register(router)
	stores := store.Handler{DB: pool, Origin: origin}
	stores.Register(router)
	cart.Register(router, stores)
	payment.Register(router, stores, payment.Sandbox{})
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
	hidden := func(where, text string, numbers ...string) {
		t.Helper()
		for _, number := range numbers {
			if strings.Contains(text, number) {
				t.Fatalf("%s has the full account", where)
			}
		}
	}
	owner, finance, seller := caller{cookie: "pay-owner"}, caller{cookie: "pay-finance"}, caller{cookie: "pay-seller"}
	manager, stranger := caller{cookie: "pay-admin"}, caller{cookie: "pay-stranger"}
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
	first, second := enter("7101"), enter("7102")
	revision := ""
	order := func(extra string) string {
		return `{"lines":[{"variant_id":"` + variant + `","quantity":"1"}],"name":"Ali","phone":"901112233"` + extra + `,"pricing_revision":"` + revision + `"}`
	}
	quote := func(contains ...string) string {
		t.Helper()
		text := expect(first, "POST", preview, "", order(""), 200, contains...)
		var out struct {
			Revision string `json:"pricing_revision"`
		}
		must(json.Unmarshal([]byte(text), &out))
		revision = out.Revision
		return text
	}
	// pick selects a method of this store together with pickup.
	pick := func(method string) string { return options(shop, method, "pickup") }
	place := func(c caller, key, extra string) string {
		t.Helper()
		var out map[string]string
		must(json.Unmarshal([]byte(expect(c, "POST", checkout, key, order(extra), 201)), &out))
		return out["order_id"]
	}

	// Without settings only cash is on.
	expect(owner, "GET", settings, "", "", 200, `"method":"cash","version":0,"enabled":true`, `"method":"transfer","version":0,"enabled":false`, `"method":"click","version":0,"enabled":false`)
	if text := quote(`"type":"cash"`, `"due_minor":"0"`); strings.Contains(text, "transfer") || strings.Contains(text, "click") {
		t.Fatal("a method is on by default: " + text)
	}
	inCash := order(pick("cash"))
	old := place(first, "cash", pick("cash"))
	for _, body := range []string{order(""), order(pick("cash")[:strings.LastIndex(pick("cash"), ",")]), order(`,"payment_method":"cash"`)} {
		if w := call(first, "POST", checkout, "no-option", body); w.Code != 422 && w.Code != 400 {
			t.Fatalf("an order without options: %d %s", w.Code, w.Body)
		}
	}
	expect(first, "GET", history+"/"+old, "", "", 200, `"method":"cash"`, `"status":"unpaid"`, `"due_minor":"45000000"`)
	expect(first, "POST", history+"/"+old+"/payment-attempts", "cash", "{}", 409, "PAYMENT_METHOD_UNAVAILABLE")

	// Roles and tenants.
	off := `{"expected_version":0,"enabled":false}`
	for _, c := range []caller{manager, seller} {
		expect(c, "PATCH", transfer, "", off, 403)
	}
	expect(seller, "GET", settings, "", "", 403)
	expect(manager, "GET", settings, "", "", 200)
	expect(stranger, "GET", settings, "", "", 404)
	expect(stranger, "PATCH", transfer, "", off, 404)
	expect(first, "GET", settings, "", "", 401)
	expect(owner, "PATCH", settings+"/barter", "", off, 404)

	// A method that cannot work stays off.
	expect(owner, "PATCH", transfer, "", `{"expected_version":0,"enabled":true}`, 422, "INCOMPLETE_DETAILS")
	expect(owner, "PATCH", settings+"/click", "", `{"expected_version":0,"enabled":true}`, 422, "PROVIDER_UNAVAILABLE")
	expect(owner, "PATCH", settings+"/click", "", `{"expected_version":0,"test":{"merchant_id":"12","service_id":"34","secret_key":"x"}}`, 422)
	expect(owner, "PATCH", settings+"/click", "", `{"expected_version":0,"test":{"merchant_id":"12","service_id":"34"}}`, 200, `"enabled":false`, `"merchant_id":"12"`)
	details := func(number string) string {
		return `"details":{"kind":"card","holder":"ALI VALIYEV","account":"` + number + `","bank":"Sinov bank"}`
	}
	expect(finance, "PATCH", transfer, "", `{"expected_version":0,"enabled":true,`+details(card)+`}`, 422, "DETAILS_NOT_CONFIRMED")
	expect(finance, "PATCH", transfer, "", `{"expected_version":0,"instruction":"CVV kodni yuboring"}`, 422, "SECRET_REQUEST")
	expect(finance, "PATCH", transfer, "", `{"expected_version":0,"instruction":"Karta 0000 1111 2222 3333"}`, 422, "ACCOUNT_IN_TEXT")
	var refused *pgconn.PgError
	if _, err = admin.Exec(ctx, `INSERT INTO tezroq.payment_methods(organization_id,store_id,method,enabled) VALUES ($1,$2,'transfer',true)`, org, shop); !errors.As(err, &refused) || refused.Code != "23514" {
		t.Fatalf("the database accepted an unusable method: %v", err)
	}

	// Two edits of one version: one wins.
	body := `{"expected_version":0,"enabled":true,"confirmed":true,"instruction":"Izohga buyurtma raqamini yozing",` + details("0000 1111 2222 3333") + `}`
	codes := make(chan int, 2)
	for range 2 {
		go func() { codes <- call(finance, "PATCH", transfer, "", body).Code }()
	}
	if a, b := <-codes, <-codes; a+b != 200+409 {
		t.Fatalf("parallel edits got %d and %d", a, b)
	}
	for _, c := range []caller{owner, finance, manager} {
		hidden("settings", expect(c, "GET", settings, "", "", 200, `"version":1,"enabled":true`, "•••• 3333"), card)
	}
	// The buyer sees the method and a masked account before the order.
	text := quote(`"type":"transfer"`, `"due_minor":"45000000"`, "•••• 3333", "Izohga buyurtma raqamini yozing")
	hidden("preview", text, card)
	hidden("public settings", expect(caller{}, "GET", "shop/tolov", "", "", 200), card, "3333")

	id := place(first, "transfer", pick("transfer"))
	expect(first, "POST", checkout, "transfer", order(pick("transfer")), 200, id)
	expect(first, "POST", checkout, "transfer", order(pick("cash")), 409, "IDEMPOTENCY_KEY_REUSED")

	// A change of the details needs a new confirmation. The order keeps its terms.
	expect(owner, "PATCH", transfer, "", `{"expected_version":0,"enabled":false}`, 409, "STALE_CONFIG")
	expect(owner, "PATCH", transfer, "", `{"expected_version":1,`+details(newCard)+`}`, 422, "DETAILS_NOT_CONFIRMED")
	expect(owner, "PATCH", transfer, "", `{"expected_version":1,"confirmed":true,`+details(newCard)+`}`, 200, `"version":2`, "•••• 6666")
	// The buyer saw the details of version 1.
	expect(first, "POST", checkout, "stale", order(pick("transfer")), 409, "SALES_TERMS_CHANGED")
	expect(owner, "PATCH", transfer, "", `{"expected_version":2,"enabled":false}`, 200, `"version":3`)
	expect(first, "POST", checkout, "off", order(pick("transfer")), 409, "PAYMENT_METHOD_UNAVAILABLE")
	own := expect(first, "GET", history+"/"+id, "", "", 200, card, `"method":"transfer"`, `"status":"unpaid"`, `"due_minor":"45000000"`, `"advance_minor":"45000000"`)
	hidden("order", own, newCard)
	expect(second, "GET", history+"/"+id, "", "", 404)
	sellerOrder := "stores/" + shop + "/orders/" + id
	hidden("seller order", expect(owner, "GET", sellerOrder, "", "", 200, `"method":"transfer"`, `"status":"unpaid"`), card)

	// Parallel attempts with different keys give one attempt.
	attempts := history + "/" + id + "/payment-attempts"
	replies := make(chan *httptest.ResponseRecorder, 10)
	for i := range 10 {
		go func() { replies <- call(first, "POST", attempts, "try-"+strconv.Itoa(i), "{}") }()
	}
	type attempt struct {
		ID     string `json:"attempt_id"`
		Minor  string `json:"amount_minor"`
		Status string `json:"status"`
	}
	var live attempt
	made := 0
	for range 10 {
		w := <-replies
		var a attempt
		if w.Code != 200 && w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &a) != nil || live.ID != "" && a != live {
			t.Fatalf("parallel attempt %d %s", w.Code, w.Body)
		}
		live = a
		if w.Code == 201 {
			made++
		}
	}
	if made != 1 || live.Minor != "45000000" || live.Status != "open" {
		t.Fatalf("%d attempts created, last %+v", made, live)
	}
	expect(second, "POST", attempts, "foreign", "{}", 404)
	expect(first, "POST", attempts, "body", `{"amount_minor":"1"}`, 400)
	expect(first, "POST", attempts, "", "{}", 422)

	// An attempt is not money: the seller cannot confirm until a receipt covers it.
	confirm := `{"expected_version":1,"status":"confirmed","reason":"ok"}`
	expect(owner, "POST", sellerOrder+"/transitions", "early", confirm, 409)
	receipt := func(key, minor string) string {
		t.Helper()
		var out map[string]string
		must(json.Unmarshal([]byte(expect(finance, "POST", sellerOrder+"/payments", key, `{"amount_minor":"`+minor+`","currency":"UZS","method":"bank","reference":"`+key+`","confirmed":true}`, 201)), &out))
		return out["id"]
	}
	partial := receipt("pay-half", "20000000")
	expect(first, "GET", history+"/"+id, "", "", 200, `"status":"partial"`, `"due_minor":"25000000"`)
	// The amount changed, so the next attempt replaces the open one.
	expect(first, "POST", attempts, "rest", "{}", 201, `"amount_minor":"25000000"`)
	expect(first, "POST", attempts, "rest", "{}", 200, `"amount_minor":"25000000"`)
	exec(`UPDATE tezroq.payment_attempts SET status='pending_review' WHERE order_id=$1 AND status='open'`, id)
	expect(first, "GET", history+"/"+id, "", "", 200, `"status":"pending_review"`)
	expect(first, "POST", attempts, "again", "{}", 200, `"status":"pending_review"`)
	expect(owner, "POST", sellerOrder+"/transitions", "review", confirm, 409)
	exec(`UPDATE tezroq.payment_attempts SET status='rejected' WHERE order_id=$1 AND status='pending_review'`, id)
	expect(first, "GET", history+"/"+id, "", "", 200, `"status":"rejected"`)
	expect(first, "POST", attempts, "retry-unverified", "{}", 409)
	// This low-level fixture manufactured a rejected attempt without a
	// receipt review; it must not enable a real retry. Reset only this
	// synthetic row before testing the remaining payment amount.
	exec(`UPDATE tezroq.payment_attempts SET status='cancelled' WHERE order_id=$1 AND status='rejected'`, id)
	expect(first, "POST", attempts, "retry", "{}", 201)
	rest := receipt("pay-rest", "25000000")
	hidden("paid order", expect(first, "GET", history+"/"+id, "", "", 200, `"status":"paid"`, `"due_minor":"0"`, "•••• 3333"), card)
	expect(first, "POST", attempts, "extra", "{}", 409, "NOTHING_DUE")
	expect(owner, "POST", sellerOrder+"/transitions", "now", confirm, 200)
	for payment, minor := range map[string]string{partial: "20000000", rest: "25000000"} {
		refund := `{"amount_minor":"` + minor + `","currency":"UZS","reason":"test"}`
		expect(finance, "POST", "stores/"+shop+"/payments/"+payment+"/refunds", "back-"+minor, refund, 201)
		expect(finance, "POST", "stores/"+shop+"/payments/"+payment+"/refunds/confirm", "back-"+minor, refund, 201)
	}
	expect(owner, "GET", sellerOrder, "", "", 200, `"status":"refunded"`, `"refunded_minor":"45000000"`, `"paid_minor":"0"`)

	// Without a ready method the store takes no orders, but a repeat still finds its order.
	expect(owner, "PATCH", settings+"/cash", "", `{"expected_version":0,"enabled":false}`, 200)
	quote(`"payment_options":[]`)
	expect(first, "POST", checkout, "no-cash", order(pick("cash")), 409, "PAYMENT_METHOD_UNAVAILABLE")
	expect(first, "POST", checkout, "cash", inCash, 200, old)

	// Nothing leaks through the audit log or another tenant, and terms are frozen.
	var trail string
	must(admin.QueryRow(ctx, `SELECT string_agg(diff::text,' ') FROM tezroq.audit_log WHERE store_id=$1 AND resource='payment_methods'`, shop).Scan(&trail))
	hidden("audit log", trail, card, newCard)
	if !strings.Contains(trail, `"account_last4"`) || !strings.Contains(trail, "6666") {
		t.Fatal("the audit log misses the change of the account: " + trail)
	}
	var visible int
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, users["stranger"], other, foreign); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.payment_methods)+(SELECT count(*) FROM tezroq.payment_attempts)`).Scan(&visible)
	}))
	if visible != 0 {
		t.Fatalf("another tenant sees %d rows", visible)
	}
	for _, sql := range []string{`UPDATE tezroq.orders SET payment_snapshot='{}'`, `UPDATE tezroq.orders SET payment_method='cash'`, `UPDATE tezroq.payment_attempts SET amount_minor=1`} {
		if _, err = pool.Exec(ctx, sql); !errors.As(err, &refused) || refused.Code != "42501" {
			t.Fatalf("%s: %v", sql, err)
		}
	}
}

// The previous release runs on the schema after a rollback, and the migrations
// apply again after it.
func TestPaymentMethodsRollback(t *testing.T) {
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
	name := fmt.Sprintf("payment_%d", time.Now().UnixNano())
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
	state := func() (n int) {
		t.Helper()
		must(pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema='tezroq' AND table_name='orders' AND column_name LIKE 'payment_%')
 +(SELECT count(*) FROM pg_tables WHERE schemaname='tezroq' AND tablename IN ('payment_methods','payment_attempts'))
 +(SELECT count(*) FROM tezroq.permissions WHERE code='finance.settings')`).Scan(&n))
		return n
	}
	if n := state(); n != 5 {
		t.Fatalf("after Up: %d of 5 objects", n)
	}
	if _, err = p.DownTo(ctx, 59); err != nil {
		t.Fatal(err)
	}
	if n := state(); n != 0 {
		t.Fatalf("after Down: %d objects stay", n)
	}
	must(Migrate(ctx, pool))
	if n := state(); n != 5 {
		t.Fatalf("after the second Up: %d of 5 objects", n)
	}
}
