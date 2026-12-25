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
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/modules/quote"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/operator"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/pressly/goose/v3"
)

// openForQuotes makes the store sell by a quote and take offers now, as the
// activation of such terms does.
func openForQuotes(t *testing.T, admin *pgx.Conn, org, shop, user string) {
	t.Helper()
	err := pgx.BeginFunc(t.Context(), admin, func(tx pgx.Tx) error {
		for _, sql := range []string{
			`INSERT INTO tezroq.sales_policies(organization_id,store_id,version,terms,actor_id,activated_at)
 SELECT $1,$2,count(*)+1,'{"path":"quote","consultation":true}',$3,now() FROM tezroq.sales_policies WHERE store_id=$2`,
			`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id)
 SELECT $1,$2,coalesce(max(version),0)+1,1,coalesce((array_agg(layers ORDER BY version DESC))[1],'{}')||'{"storefront":{"color":"#126755","logo":"","open":false,"require_name":true,"require_phone":true,"product_link":""}}',$3
 FROM tezroq.settings_versions WHERE store_id=$2`,
			`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id)
 SELECT $1,$2,count(*)+1,'live',$3 FROM tezroq.sales_states WHERE store_id=$2`,
		} {
			if _, err := tx.Exec(t.Context(), sql, org, shop, user); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// checkSalesState covers B05, B11 and D21 of docs/product.md on the server:
// what each state refuses, and that the work in progress continues.
func checkSalesState(t *testing.T, dsn string) {
	const (
		org, other        = "10000000-0000-4000-8000-0000000e5001", "10000000-0000-4000-8000-0000000e5002"
		shop, foreign     = "20000000-0000-4000-8000-0000000e5001", "20000000-0000-4000-8000-0000000e5002"
		branch, warehouse = "d0000000-0000-4000-8000-0000000e5001", "e0000000-0000-4000-8000-0000000e5001"
		token             = "1:test"
		botToken          = "9701:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
		seat              = "stores/" + shop
		read              = seat + "/sales-state"
		history           = "shop/holat/me/orders/"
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
	pool, err := Open(ctx, u.String(), API, "4", 5*time.Second)
	must(err)
	defer pool.Close()

	for i, id := range []string{org, other} {
		s, slug := []string{shop, foreign}[i], []string{"holat", "holat-ikki"}[i]
		exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,$2)`, id, slug)
		exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)`, id, s, slug)
		exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, id, s, branch)
		exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, id, s, branch, warehouse)
	}
	users := map[string]string{}
	for i, role := range []string{"owner", "admin", "seller", "finance", "stranger"} {
		id, o, s, r := fmt.Sprintf("30000000-0000-4000-8000-0000000e500%d", i), org, shop, role
		if role == "stranger" {
			o, s, r = other, foreign, "owner"
		}
		users[role] = id
		exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,$2)`, id, "state-"+role+"@example.org")
		exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,$4)`, o, s, id, r)
		h := sha256.Sum256([]byte("state-" + role))
		exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email',$2,$3,$4)`, h[:], "state-"+role+"@example.org", o, s)
	}
	root := sha256.Sum256([]byte("state-root"))
	exec(`SELECT tezroq.add_platform_admin('state-root@example.org')`)
	exec(`INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email','state-root@example.org')`, root[:])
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
		product, err := w.Create(ctx, catalog.Product{Category: category, Name: "Tort", Unit: "pcs", Variants: []catalog.Variant{{SKU: "HOLAT", Options: map[string]string{"size": "M"}}}})
		if err != nil {
			return err
		}
		if err = w.Transition(ctx, product, "published"); err != nil {
			return err
		}
		if err = tx.QueryRow(ctx, `SELECT id::text FROM tezroq.variants WHERE product_id=$1`, product).Scan(&variant); err != nil {
			return err
		}
		return inventory.Apply(ctx, tx, users["owner"], org, shop, "state-receipt", inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: variant, Quantity: "50"})
	}))
	exec(`UPDATE tezroq.variants SET price_minor=45000000 WHERE id=$1`, variant)
	exec(`INSERT INTO tezroq.payment_methods(organization_id,store_id,method,enabled,kind,holder,account,confirmed_at,confirmed_by)
 VALUES ($1,$2,'transfer',true,'card','ALI VALIYEV','0000111122223333',now(),$3)`, org, shop, users["owner"])
	defer exec(`DELETE FROM tezroq.outbox WHERE store_id=$1`, shop)

	router := chi.NewRouter()
	service := login.Service{DB: pool, Origin: origin, Buyer: func(raw string, now time.Time) (login.Account, []byte) { return integrations.Telegram(token, raw, now) }}
	service.Register(router)
	stores := store.Handler{DB: pool, Origin: origin, Platform: "/platform/", Media: &receiptBucket{data: map[string][]byte{}}}
	stores.Register(router)
	telegram := &fakeTelegram{secrets: map[string]string{}, fail: map[string]int{}}
	bots := &bot.Service{DB: pool, Key: bot.NewKey(), Origin: origin, Shared: 9700, Transport: telegram}
	chats := &chat.Service{On: true, Bots: bots, Token: "9700:ccccccccccccccccccccccccccccccccccc"}
	operator.Register(router, stores, "/admin/", bots)
	cart.Register(router, stores)
	payment.Register(router, stores, payment.Sandbox{})
	quote.Register(router, stores)
	policy.Register(router, stores, true)
	chat.Register(router, stores, chats)
	router.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(pool, "9700", "shared-secret", bots, chats))
	type caller struct{ cookie, telegram string }
	send := func(c caller, method, path, key, typ, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", typ)
		r.Header.Set("Origin", origin)
		r.Header.Set("Idempotency-Key", key)
		r.Header.Set("X-Telegram-User", c.telegram)
		r.AddCookie(&http.Cookie{Name: "__Host-session", Value: c.cookie})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	check := func(w *httptest.ResponseRecorder, status int, contains ...string) map[string]any {
		t.Helper()
		if w.Code != status {
			t.Fatalf("got %d want %d: %s", w.Code, status, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("missing %s in %s", part, w.Body)
			}
		}
		out := map[string]any{}
		must(json.Unmarshal(w.Body.Bytes(), &out))
		return out
	}
	call := func(c caller, method, path, key, body string, status int, contains ...string) map[string]any {
		t.Helper()
		return check(send(c, method, path, key, "application/json", body), status, contains...)
	}
	owner, seller, finance := caller{cookie: "state-owner"}, caller{cookie: "state-seller"}, caller{cookie: "state-finance"}
	enter := func(telegram string) caller {
		t.Helper()
		body, err := json.Marshal(map[string]string{"initData": signedInitData(token, telegram)})
		must(err)
		w := send(caller{}, "POST", "auth/telegram", "", "application/json", string(body))
		if w.Code != 204 {
			t.Fatalf("Mini App login %d", w.Code)
		}
		return caller{w.Result().Cookies()[0].Value, telegram}
	}
	buyer := enter("7501")
	call(caller{cookie: "state-root"}, "PUT", "platform/"+seat+"/bot", "", `{"token":"`+botToken+`"}`, 200, `"pending":[]`)

	order := func(method, revision string) string {
		return `{"lines":[{"variant_id":"` + variant + `","quantity":"1"}],"name":"Ali","phone":"901112233"` + options(shop, method, "pickup") + `,"pricing_revision":"` + revision + `"}`
	}
	price := func(method string) string {
		t.Helper()
		return call(buyer, "POST", "shop/holat/checkout/preview", "", order(method, ""), 200)["pricing_revision"].(string)
	}
	sent := map[string]string{}
	place := func(key, method string) string {
		t.Helper()
		sent[key] = order(method, price(method))
		return call(buyer, "POST", "shop/holat/checkout", key, sent[key], 201)["order_id"].(string)
	}
	updates := 0
	event := func(body string) string {
		t.Helper()
		updates++
		r := httptest.NewRequest("POST", "/api/v1/webhooks/telegram/9701", strings.NewReader(fmt.Sprintf(`{"update_id":%d,%s}`, updates, body)))
		r.Header.Set("X-Telegram-Bot-Api-Secret-Token", telegram.secrets["9701"])
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("webhook: %d %s", w.Code, w.Body)
		}
		return w.Body.String()
	}
	write := func(from, text string) string {
		t.Helper()
		return event(fmt.Sprintf(`"message":{"message_id":%d,"text":"%s","chat":{"id":%s,"type":"private"},"from":{"id":%s}}`, updates+1, text, from, from))
	}
	// choose selects the place of the next messages: 0 is the newest order.
	choose := func(from string, button int) {
		t.Helper()
		found := regexp.MustCompile(`"callback_data":"([^"]+)"`).FindAllStringSubmatch(write(from, "/menu"), -1)
		if len(found) == 0 {
			t.Fatal("no choice in the menu")
		}
		if button < 0 {
			button += len(found)
		}
		event(fmt.Sprintf(`"callback_query":{"id":"cb","from":{"id":%s},"data":"%s"}`, from, found[button][1]))
	}
	count := func(sql string) (n int) {
		t.Helper()
		must(admin.QueryRow(ctx, sql, shop).Scan(&n))
		return n
	}
	questions := func() int { t.Helper(); return count(`SELECT count(*) FROM tezroq.chat_messages WHERE store_id=$1`) }
	// business counts what a refusal must not create.
	business := func() int {
		t.Helper()
		return count(`SELECT (SELECT count(*) FROM tezroq.orders WHERE store_id=$1)+(SELECT count(*) FROM tezroq.reservations WHERE store_id=$1)
 +(SELECT count(*) FROM tezroq.payment_attempts WHERE store_id=$1)+(SELECT count(*) FROM tezroq.quotes WHERE store_id=$1)+(SELECT count(*) FROM tezroq.quote_versions WHERE store_id=$1)`)
	}
	version := 0
	set := func(state string, contains ...string) {
		t.Helper()
		call(owner, "POST", read, "", fmt.Sprintf(`{"expected_version":%d,"state":"%s"}`, version, state), 200, append(contains, `"state":"`+state+`"`)...)
		version++
	}
	inquiry := `{"warehouse_id":"` + warehouse + `","contact":"+998901112233","request":"Katta tort"}`
	offer := func(expected int) string {
		return fmt.Sprintf(`{"expected_version":%d,"total_minor":90000000,"advance_percent":30,"valid_until":"%s"}`, expected, time.Now().Add(48*time.Hour).Format(time.RFC3339))
	}

	// A store that is older than the states is live as before.
	call(owner, "GET", read, "", "", 200, `"version":0`, `"state":"live"`, `"path":"direct"`, `"accepts":{"inquiries":true,"offers":false,"orders":true}`, `"missing":{"inquiries_only":[],"live":[]}`)
	call(seller, "GET", read, "", "", 200)
	pause := `{"expected_version":0,"state":"paused"}`
	for _, c := range []caller{{cookie: "state-admin"}, seller, finance} {
		call(c, "POST", read, "", pause, 403, "FORBIDDEN")
	}
	call(caller{cookie: "state-stranger"}, "POST", read, "", pause, 404)
	call(caller{cookie: "state-stranger"}, "GET", read, "", "", 404)
	call(buyer, "POST", read, "", pause, 401)
	call(owner, "POST", read, "", `{"expected_version":0,"state":"draft"}`, 422, `"state"`)
	call(owner, "POST", read, "", `{"state":"paused"}`, 422, "expected_version")
	call(owner, "POST", read, "", `{"expected_version":0,"state":"paused","actor":"x"}`, 400)
	// The settings cannot open or close the store.
	call(owner, "PATCH", seat+"/settings", "", `{"expected_version":0,"schema_version":1,"layers":{"storefront":{"color":"#b83a14","open":false,"require_name":true,"require_phone":true}}}`, 422, `"field":"open"`)

	cashOrder, transferOrder := place("cash", "cash"), place("transfer", "transfer")
	attempt := call(buyer, "POST", history+transferOrder+"/payment-attempts", "a", "{}", 201)["attempt_id"].(string)
	revision := price("cash")
	write("7501", "/start")
	choose("7501", -1)
	if text := write("7501", "salom"); questions() != 1 {
		t.Fatalf("the live store lost a question: %s", text)
	}

	// B11: a method that is off takes nothing new, and its orders continue.
	methods := func(method string, version int, on bool) {
		t.Helper()
		call(owner, "PATCH", seat+"/payment-methods/"+method, "", fmt.Sprintf(`{"expected_version":%d,"enabled":%t}`, version, on), 200)
	}
	var transfer int
	must(admin.QueryRow(ctx, `SELECT version FROM tezroq.payment_methods WHERE store_id=$1 AND method='transfer'`, shop).Scan(&transfer))
	methods("transfer", transfer, false)
	if w := send(buyer, "POST", "shop/holat/checkout/preview", "", "application/json", order("cash", "")); !strings.Contains(w.Body.String(), `"type":"cash"`) || strings.Contains(w.Body.String(), "transfer") {
		t.Fatalf("a new buyer sees %s", w.Body)
	}
	call(buyer, "POST", "shop/holat/checkout", "off", order("transfer", revision), 409, "PAYMENT_METHOD_UNAVAILABLE")
	call(buyer, "GET", history+transferOrder, "", "", 200, `"method":"transfer"`)

	// D21: after the pause nothing new starts, and the old work goes on.
	set("paused", `"version":1`, `"accepts":{"inquiries":false,"offers":false,"orders":false}`, `"orders":2`, `"questions":1`)
	call(owner, "POST", read, "", pause, 200, `"version":1`)
	call(owner, "POST", read, "", `{"expected_version":0,"state":"live"}`, 409, "STALE_STATE")
	call(caller{}, "GET", "shop/holat", "", "", 200, `"open":false`, `"state":"paused"`)
	before := business()
	call(buyer, "POST", "shop/holat/checkout/preview", "", order("cash", ""), 409, "STORE_CLOSED")
	call(buyer, "POST", "shop/holat/checkout", "new", order("cash", revision), 409, "STORE_CLOSED")
	staff := `{"lines":[{"variant_id":"` + variant + `","quantity":"1"}],"warehouse_id":"` + warehouse + `","contact":"+998901112233"}`
	for _, path := range []string{"/orders", "/checkout"} {
		if w := send(owner, "POST", seat+path, "staff", "application/json", staff); w.Code < 400 || w.Code >= 500 {
			t.Fatalf("staff order in a paused store: %s %d %s", path, w.Code, w.Body)
		}
	}
	call(owner, "POST", seat+"/quotes", "", inquiry, 409, "STORE_CLOSED")
	if business() != before {
		t.Fatal("a paused store has new business")
	}
	write("7599", "/start")
	if text := write("7599", "yangi savol"); !strings.Contains(text, "yangi savol qabul qilmayapti") || questions() != 1 {
		t.Fatalf("a new question in a paused store: %s", text)
	}
	write("7501", "davomi")
	if questions() != 2 {
		t.Fatal("an open conversation stopped")
	}
	// A question about an order goes on, also when the talk was closed.
	exec(`UPDATE tezroq.chat_conversations SET status='resolved' WHERE store_id=$1`, shop)
	if text := write("7501", "yana"); !strings.Contains(text, "yangi savol qabul qilmayapti") || questions() != 2 {
		t.Fatalf("a closed conversation started again: %s", text)
	}
	choose("7501", 0)
	write("7501", "buyurtmam qani")
	if questions() != 3 {
		t.Fatal("a question about an order is lost")
	}
	// A repeat after a lost answer still finds its order.
	call(buyer, "POST", "shop/holat/checkout", "cash", sent["cash"], 200, cashOrder)
	receipt := history + transferOrder + "/payment-attempts/" + attempt + "/receipt"
	check(send(buyer, "POST", receipt, "", "image/png", receiptImage(33)), 201, `"status":"pending_review"`)
	call(owner, "POST", seat+"/payment-receipts/"+attempt+"/review", "", `{"decision":"accepted","reference":"BANK-1"}`, 200, `"status":"accepted"`)
	call(buyer, "GET", history+transferOrder, "", "", 200, `"status":"paid"`)
	move := func(order, status string, version int) {
		t.Helper()
		call(owner, "POST", seat+"/orders/"+order+"/transitions", order+status, fmt.Sprintf(`{"expected_version":%d,"status":"%s","reason":"ok"}`, version, status), 200)
	}
	for i, status := range []string{"confirmed", "processing", "ready"} {
		move(cashOrder, status, i+1)
	}
	call(owner, "POST", seat+"/orders/"+cashOrder+"/payments", "cash-paid", `{"amount_minor":"45000000","currency":"UZS","method":"cash","reference":"kassa","confirmed":true}`, 201)
	move(cashOrder, "handed_over", 4)
	move(cashOrder, "completed", 5)
	var paid string
	must(admin.QueryRow(ctx, `SELECT id::text FROM tezroq.payments WHERE store_id=$1 AND order_id=$2`, shop, transferOrder).Scan(&paid))
	refund := `{"amount_minor":"45000000","currency":"UZS","reason":"test"}`
	call(finance, "POST", seat+"/payments/"+paid+"/refunds", "back", refund, 201)
	call(finance, "POST", seat+"/payments/"+paid+"/refunds/confirm", "back", refund, 201)
	call(owner, "GET", seat+"/orders/"+transferOrder, "", "", 200, `"status":"refunded"`)

	// B05: the store that takes only inquiries gets one, and nobody can pay.
	call(owner, "PUT", read+"/sections", "", `{"hidden":["messages"]}`, 200, `{"key":"messages","hidden":true`)
	set("inquiries_only", `"accepts":{"inquiries":true,"offers":false,"orders":false}`, `{"key":"messages","hidden":false,"new_work":true`)
	call(caller{}, "GET", "shop/holat", "", "", 200, `"open":false`, `"state":"inquiries_only"`)
	before = questions()
	if text := write("7599", "tort bormi"); !strings.Contains(text, "yuborildi") || questions() != before+1 {
		t.Fatalf("the inquiry is lost: %s", text)
	}
	request := call(owner, "POST", seat+"/quotes", "", inquiry, 201)["id"].(string)
	before = business()
	call(buyer, "POST", "shop/holat/checkout/preview", "", order("cash", ""), 409, "STORE_CLOSED")
	call(buyer, "POST", "shop/holat/checkout", "new", order("cash", revision), 409, "STORE_CLOSED")
	call(owner, "POST", seat+"/quotes/"+request+"/versions", "", offer(0), 409, "OFFERS_CLOSED")
	if business() != before {
		t.Fatal("a store that takes only inquiries sent an offer or a payment")
	}

	// A quote store is closed for an older API, and its offers wait in a pause.
	set("live", `"accepts":{"inquiries":true,"offers":false,"orders":true}`)
	call(owner, "POST", seat+"/quotes/"+request+"/versions", "", offer(0), 409, "OFFERS_CLOSED")
	sell := func(expected int, terms, path string) {
		t.Helper()
		call(owner, "PUT", seat+"/sales-policy/draft", "", fmt.Sprintf(`{"expected_version":%d,"terms":%s}`, expected, terms), 200)
		call(owner, "POST", seat+"/sales-policy/activate", "", fmt.Sprintf(`{"expected_version":%d}`, expected+1), 200)
		version++
		call(owner, "GET", read, "", "", 200, `"state":"live"`, `"path":"`+path+`"`, fmt.Sprintf(`"version":%d`, version))
	}
	mirror := func(want bool) {
		t.Helper()
		var open bool
		must(admin.QueryRow(ctx, `SELECT (layers->'storefront'->>'open')::bool FROM tezroq.settings_versions WHERE store_id=$1 ORDER BY version DESC LIMIT 1`, shop).Scan(&open))
		if open != want {
			t.Fatalf("an older API sees open=%v", open)
		}
	}
	sell(0, `{"path":"quote","consultation":true}`, "quote")
	mirror(false)
	old := `INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id)
 SELECT organization_id,store_id,version+1,1,jsonb_set(layers,'{storefront,open}',$2::jsonb),actor_id FROM tezroq.settings_versions WHERE store_id=$1 ORDER BY version DESC LIMIT 1`
	var refused *pgconn.PgError
	if _, err = admin.Exec(ctx, old, shop, "true"); !errors.As(err, &refused) || refused.ConstraintName != "quote_store_closed" {
		t.Fatalf("an older API opened a quote store: %v", err)
	}
	call(buyer, "POST", "shop/holat/checkout/preview", "", order("cash", ""), 409)
	call(owner, "POST", seat+"/quotes/"+request+"/versions", "", offer(0), 201)
	set("paused", `"offers":1`)
	before = business()
	call(owner, "POST", seat+"/quotes/"+request+"/accept", "", `{"version":1}`, 409, "OFFERS_CLOSED")
	call(owner, "POST", seat+"/quotes/"+request+"/versions", "", offer(1), 409, "OFFERS_CLOSED")
	if business() != before {
		t.Fatal("a paused store took an offer")
	}
	set("live")
	mirror(false)
	call(owner, "POST", seat+"/quotes/"+request+"/accept", "", `{"version":1}`, 409, "BUYER_CONSENT_REQUIRED")
	call(owner, "POST", seat+"/quotes/"+request+"/reject", "", `{"expected_version":1}`, 200)
	// A06/A07/D08/B07: buyer-bound quote, with a tracked catalog line and exact negotiated terms.
	exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id)
 SELECT organization_id,store_id,version+1,1,jsonb_set(layers,'{store}',coalesce(layers->'store','{}')||jsonb_build_object('stock',true,'warehouse_id',$2::text,'unit','pcs')),actor_id FROM tezroq.settings_versions WHERE store_id=$1 ORDER BY version DESC LIMIT 1`, shop, warehouse)
	qpath := "shop/holat/me/chat/inquiries"
	ask := fmt.Sprintf(`{"text":"Kelishamiz","lines":[{"variant_id":%q,"quantity":"2"}]}`, variant)
	inquiryID := call(buyer, "POST", qpath, "bound-1", ask, 200)["id"].(string)
	boundPath := seat + "/quote-inquiries/" + inquiryID + "/offer"
	methods("transfer", transfer+1, true)
	draftOffer := func(v int) string {
		return fmt.Sprintf(`{"expected_version":%d,"lines":[{"variant_id":%q,"quantity":2,"unit_minor":"40000000","discount_minor":"0"}],"fulfillment":"pickup","address":"Navoiy 1","delivery_minor":"0","ready_at":%q,"payment_method":"transfer","timing":"full","advance_percent":100}`, v, variant, time.Now().Add(96*time.Hour).UTC().Format(time.RFC3339))
	}
	var orderBefore, holdsBefore, cashBefore int
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.orders WHERE store_id=$1),(SELECT count(*) FROM tezroq.reservations WHERE store_id=$1),(SELECT count(*) FROM tezroq.payments WHERE store_id=$1)`, shop).Scan(&orderBefore, &holdsBefore, &cashBefore))
	first := call(owner, "POST", boundPath, "", draftOffer(0), 200, "quoted", "80000000")["offer"].(map[string]any)
	quoteID := first["id"].(string)
	var duration bool
	must(admin.QueryRow(ctx, `SELECT abs(extract(epoch FROM(valid_until-created_at))-259200)<1 FROM tezroq.quote_versions WHERE quote_id=$1 AND version=1`, quoteID).Scan(&duration))
	if !duration {
		t.Fatal("D08 default offer validity is not 72h")
	}
	call(owner, "GET", boundPath, "", "", 200, quoteID, "Navoiy 1")
	call(buyer, "GET", "shop/holat/me/quotes", "", "", 200, quoteID, "Tort")
	otherBuyer := enter("7502")
	qp := "shop/holat/me/quotes/" + quoteID
	call(otherBuyer, "GET", qp, "", "", 404, "QUOTE_NOT_FOUND")
	call(otherBuyer, "POST", qp+"/accept", "", `{"version":1}`, 404, "QUOTE_NOT_FOUND")
	call(owner, "POST", seat+"/quotes/"+quoteID+"/accept", "", `{"version":1}`, 409, "BUYER_CONSENT_REQUIRED")
	call(owner, "POST", boundPath, "", draftOffer(1), 200, `"version":2`)
	call(buyer, "POST", qp+"/accept", "", `{"version":1}`, 409, "QUOTE_VERSION_STALE")
	// No reservations or receipts before buyer consent.
	var nOrders, nHolds, nCash int
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.orders WHERE store_id=$1),(SELECT count(*) FROM tezroq.reservations WHERE store_id=$1),(SELECT count(*) FROM tezroq.payments WHERE store_id=$1)`, shop).Scan(&nOrders, &nHolds, &nCash))
	if nOrders != orderBefore || nHolds != holdsBefore || nCash != cashBefore {
		t.Fatal("offer created commitment without buyer consent")
	}
	accepts := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { accepts <- send(buyer, "POST", qp+"/accept", "", "application/json", `{"version":2}`) }()
	}
	qA, qB := check(<-accepts, 200), check(<-accepts, 200)
	if qA["order_id"] != qB["order_id"] {
		t.Fatal("A06 duplicate buyer acceptance")
	}
	qOrder := qA["order_id"].(string)
	var match bool
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*)=1 FROM tezroq.orders WHERE id=$1 AND status='pending' AND total=80000000 AND source='quote') AND (SELECT count(*)=1 FROM tezroq.reservation_items ri JOIN tezroq.orders o ON ri.reservation_id=o.reservation_id WHERE o.id=$1) AND (SELECT count(*)=1 FROM tezroq.order_items WHERE order_id=$1 AND quantity=2 AND unit_price=40000000) AND (SELECT order_id=$1 FROM tezroq.chat_messages WHERE id=$2)`, qOrder, inquiryID).Scan(&match))
	if !match {
		t.Fatal("B07 quote did not freeze agreed items/order/link and one stock hold")
	}
	var expires time.Time
	must(admin.QueryRow(ctx, `SELECT r.expires_at FROM tezroq.reservations r JOIN tezroq.orders o ON o.reservation_id=r.id WHERE o.id=$1`, qOrder).Scan(&expires))
	exec(`UPDATE tezroq.quote_versions SET valid_until=now()-interval '1 minute' WHERE quote_id=$1 AND version=2`, quoteID)
	call(buyer, "POST", qp+"/accept", "", `{"version":2}`, 200, qOrder)
	var after time.Time
	must(admin.QueryRow(ctx, `SELECT r.expires_at FROM tezroq.reservations r JOIN tezroq.orders o ON o.reservation_id=r.id WHERE o.id=$1`, qOrder).Scan(&after))
	if !after.Equal(expires) {
		t.Fatal("D08 quote timer changed accepted order hold")
	}
	// Expired unaccepted quote and changed catalog price cannot be accepted.
	secondID := call(buyer, "POST", qpath, "bound-2", ask, 200)["id"].(string)
	secondPath := seat + "/quote-inquiries/" + secondID + "/offer"
	secondQuote := call(owner, "POST", secondPath, "", draftOffer(0), 200)["offer"].(map[string]any)["id"].(string)
	p2 := "shop/holat/me/quotes/" + secondQuote
	exec(`UPDATE tezroq.quote_versions SET valid_until=now()-interval '1 minute' WHERE quote_id=$1`, secondQuote)
	call(buyer, "POST", p2+"/accept", "", `{"version":1}`, 409, "QUOTE_EXPIRED")
	call(owner, "POST", secondPath, "", draftOffer(1), 200, `"version":2`)
	exec(`UPDATE tezroq.variants SET price_minor=46000000 WHERE id=$1`, variant)
	call(buyer, "POST", p2+"/accept", "", `{"version":2}`, 409, "QUOTE_VERSION_STALE")
	exec(`UPDATE tezroq.variants SET price_minor=45000000 WHERE id=$1`, variant)
	call(buyer, "POST", p2+"/reject", "", `{"version":2}`, 200, "rejected")
	call(buyer, "POST", p2+"/reject", "", `{"version":2}`, 200, "rejected")
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.orders WHERE store_id=$1),(SELECT count(*) FROM tezroq.reservations WHERE store_id=$1),(SELECT count(*) FROM tezroq.payments WHERE store_id=$1)`, shop).Scan(&nOrders, &nHolds, &nCash))
	if nOrders != orderBefore+1 || nHolds != holdsBefore+1 || nCash != cashBefore {
		t.Fatal("expired or stale offer created order/payment")
	}
	// The bound quote retains the transfer agreement, and B07 duplicate proof/review produces one receipt.
	qAttempt := call(buyer, "POST", history+qOrder+"/payment-attempts", "bound-quote-pay", "{}", 201, "80000000")["attempt_id"].(string)
	rpath := history + qOrder + "/payment-attempts/" + qAttempt + "/receipt"
	check(send(buyer, "POST", rpath, "", "image/png", receiptImage(77)), 201, "pending_review")
	w2 := send(buyer, "POST", rpath, "", "image/png", receiptImage(77))
	if w2.Code != 200 && w2.Code != 201 && w2.Code != 409 {
		t.Fatalf("repeated proof: %d %s", w2.Code, w2.Body.String())
	}
	call(owner, "POST", seat+"/payment-receipts/"+qAttempt+"/review", "", `{"decision":"accepted","reference":"BOUND-BANK"}`, 200, "accepted")
	call(owner, "POST", seat+"/payment-receipts/"+qAttempt+"/review", "", `{"decision":"accepted","reference":"BOUND-BANK"}`, 200, "accepted")
	var paidCount int
	must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.payments WHERE order_id=$1`, qOrder).Scan(&paidCount))
	if paidCount != 1 {
		t.Fatal("B07 repeated proof created duplicate receipt")
	}
	// B06: tracked goods plus a calendar appointment are reserved in one
	// transaction. Two distinct buyers cannot both take the last appointment.
	var mixedSlot string
	var mixedTime time.Time
	must(admin.QueryRow(ctx, `INSERT INTO tezroq.calendar_slots(organization_id,store_id,starts_at,capacity) VALUES($1,$2,date_trunc('minute',now()+interval '5 days'),1) RETURNING id::text,starts_at`, org, shop).Scan(&mixedSlot, &mixedTime))
	mixedOffer := func(c caller, key string) string {
		iq := call(c, "POST", qpath, key, ask, 200)["id"].(string)
		body := fmt.Sprintf(`{"expected_version":0,"lines":[{"variant_id":%q,"quantity":1,"unit_minor":"40000000","discount_minor":"0"}],"fulfillment":"pickup","address":"Navoiy 1","delivery_minor":"0","ready_at":%q,"slot_id":%q,"slot_units":1,"payment_method":"cash","timing":"receipt","advance_percent":0}`, variant, mixedTime.UTC().Format(time.RFC3339Nano), mixedSlot)
		return call(owner, "POST", seat+"/quote-inquiries/"+iq+"/offer", "", body, 200)["offer"].(map[string]any)["id"].(string)
	}
	ma, mb := mixedOffer(buyer, "mixed-a"), mixedOffer(otherBuyer, "mixed-b")
	type mixedResult struct {
		buyer    caller
		id       string
		response *httptest.ResponseRecorder
	}
	mixedResults := make(chan mixedResult, 2)
	for _, x := range []struct {
		c  caller
		id string
	}{{buyer, ma}, {otherBuyer, mb}} {
		go func() {
			mixedResults <- mixedResult{x.c, x.id, send(x.c, "POST", "shop/holat/me/quotes/"+x.id+"/accept", "", "application/json", `{"version":1}`)}
		}()
	}
	var mixedOrder string
	for range 2 {
		got := <-mixedResults
		if got.response.Code == 200 && mixedOrder == "" {
			mixedOrder = check(got.response, 200)["order_id"].(string)
			call(got.buyer, "POST", "shop/holat/me/quotes/"+got.id+"/accept", "", `{"version":1}`, 200, mixedOrder)
		} else {
			check(got.response, 409, "CAPACITY_UNAVAILABLE")
			call(got.buyer, "POST", "shop/holat/me/quotes/"+got.id+"/reject", "", `{"version":1}`, 200)
		}
	}
	var mixedOK bool
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*)=1 FROM tezroq.reservations WHERE slot_id=$2 AND status='active')
 AND (SELECT count(*)=1 FROM tezroq.reservation_items i JOIN tezroq.orders o ON o.reservation_id=i.reservation_id WHERE o.id=$1)
 AND NOT EXISTS(SELECT FROM tezroq.production_tasks WHERE order_id=$1)`, mixedOrder, mixedSlot).Scan(&mixedOK))
	if !mixedOK {
		t.Fatal("mixed slot/stock not atomic")
	}
	call(owner, "POST", seat+"/orders/"+mixedOrder+"/transitions", "cancel-mixed", `{"status":"cancelled","reason":"test","expected_version":1}`, 200)
	methods("transfer", transfer+2, false)

	// A07 date/capacity: two distinct buyers can see the last appointment in
	// their offers. Only the first consent can reserve it; neither offer itself does.
	exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id)
 SELECT organization_id,store_id,version+1,1,jsonb_set(layers,'{store}',coalesce(layers->'store','{}')||jsonb_build_object('stock',false,'made_to_order',true,'preparation_duration',60,'reservation',false)),actor_id FROM tezroq.settings_versions WHERE store_id=$1 ORDER BY version DESC LIMIT 1`, shop)
	var slotID string
	var slotTime time.Time
	must(admin.QueryRow(ctx, `INSERT INTO tezroq.calendar_slots(organization_id,store_id,starts_at,capacity) VALUES($1,$2,date_trunc('minute',now()+interval '4 days'),1) RETURNING id::text,starts_at`, org, shop).Scan(&slotID, &slotTime))
	slotDraft := fmt.Sprintf(`{"expected_version":0,"lines":[{"name":"Individual buyurtma","quantity":1,"unit_minor":"15000000","discount_minor":"0"}],"fulfillment":"pickup","address":"Navoiy 1","delivery_minor":"0","ready_at":%q,"slot_id":%q,"slot_units":1,"payment_method":"cash","timing":"receipt","advance_percent":0}`, slotTime.UTC().Format(time.RFC3339Nano), slotID)
	slotOffer := func(c caller, key string) string {
		q := call(c, "POST", qpath, key, `{"text":"Uchrashuv vaqti","lines":[]}`, 200)["id"].(string)
		path := seat + "/quote-inquiries/" + q + "/offer"
		call(owner, "GET", path, "", "", 200, slotID, "calendar_configured")
		// A configured made-to-order calendar cannot be bypassed by a manual date.
		none := strings.Replace(slotDraft, fmt.Sprintf(`,"slot_id":%q,"slot_units":1`, slotID), "", 1)
		call(owner, "POST", path, "", none, 422, "INVALID_QUOTE")
		return call(owner, "POST", path, "", slotDraft, 200, slotID)["offer"].(map[string]any)["id"].(string)
	}
	qa := slotOffer(buyer, "slot-a")
	qb := slotOffer(otherBuyer, "slot-b")
	var sc int
	must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.reservations WHERE slot_id=$1`, slotID).Scan(&sc))
	if sc != 0 {
		t.Fatal("offer booked a calendar slot")
	}
	outcomes := make(chan struct {
		caller caller
		quote  string
		w      *httptest.ResponseRecorder
	}, 2)
	for _, x := range []struct {
		caller caller
		quote  string
	}{{buyer, qa}, {otherBuyer, qb}} {
		go func() {
			outcomes <- struct {
				caller caller
				quote  string
				w      *httptest.ResponseRecorder
			}{x.caller, x.quote, send(x.caller, "POST", "shop/holat/me/quotes/"+x.quote+"/accept", "", "application/json", `{"version":1}`)}
		}()
	}
	var winnerOrder string
	for range 2 {
		o := <-outcomes
		switch o.w.Code {
		case 200:
			ord := check(o.w, 200)["order_id"].(string)
			winnerOrder = ord
			call(o.caller, "POST", "shop/holat/me/quotes/"+o.quote+"/accept", "", `{"version":1}`, 200, ord)
		case 409:
			check(o.w, 409, "CAPACITY_UNAVAILABLE")
			call(o.caller, "POST", "shop/holat/me/quotes/"+o.quote+"/reject", "", `{"version":1}`, 200)
		default:
			t.Fatalf("slot accept %d %s", o.w.Code, o.w.Body.String())
		}
	}
	var oneSlot bool
	must(admin.QueryRow(ctx, `SELECT count(*)=1 AND sum(slot_units)=1 FROM tezroq.reservations WHERE slot_id=$1 AND status='active'`, slotID).Scan(&oneSlot))
	if !oneSlot {
		t.Fatal("two buyers oversold the last calendar slot")
	}
	call(owner, "POST", seat+"/orders/"+winnerOrder+"/transitions", "cancel-calendar", `{"status":"cancelled","reason":"Mijoz bekor qildi","expected_version":1}`, 200)
	must(admin.QueryRow(ctx, `SELECT count(*)=1 AND bool_and(status='released') FROM tezroq.reservations WHERE slot_id=$1`, slotID).Scan(&oneSlot))
	if !oneSlot {
		t.Fatal("cancelled capacity-only quote did not release slot")
	}

	// KHA-156 D09/D24/D16: individual transfer, not the ordinary 15-minute
	// timer, and protected capacity when only part of the advance arrived.
	methods("transfer", transfer+3, true)
	wu, err := url.Parse(dsn)
	must(err)
	wu.User = url.User(Worker)
	wp, err := Open(ctx, wu.String(), Worker, "2", 5*time.Second)
	must(err)
	defer wp.Close()
	draftIndividual := func(key, timing, advance string) string {
		requested := slotTime.Add(24 * time.Hour).Format("2006-01-02")
		iq := call(buyer, "POST", qpath, key, fmt.Sprintf(`{"text":"Individual avans","lines":[],"requested_date":%q}`, requested), 200)["id"].(string)
		call(buyer, "POST", qpath, key, fmt.Sprintf(`{"text":"Individual avans","lines":[],"requested_date":%q}`, requested), 200, iq)
		call(buyer, "POST", qpath, key, fmt.Sprintf(`{"text":"Individual avans","lines":[],"requested_date":%q}`, slotTime.Add(48*time.Hour).Format("2006-01-02")), 409, "IDEMPOTENCY_KEY_REUSED")
		call(owner, "GET", seat+"/quote-inquiries/"+iq+"/offer", "", "", 200)
		draft := fmt.Sprintf(`{"expected_version":0,"lines":[{"name":"Tort","quantity":1,"unit_minor":"30000000","discount_minor":"0"}],"fulfillment":"delivery","address":"Navoiy 2","phone":"+998901112233","delivery_minor":"2000000","ready_at":%q,"slot_id":%q,"slot_units":1,"payment_method":"transfer","timing":%q,%s}`, slotTime.UTC().Format(time.RFC3339Nano), slotID, timing, advance)
		return call(owner, "POST", seat+"/quote-inquiries/"+iq+"/offer", "", draft, 200)["offer"].(map[string]any)["id"].(string)
	}
	acceptIndividual := func(id string) string {
		// A store without a place in its plan takes no order. The buyer sees no plan, and the offer stays open.
		exec(`INSERT INTO tezroq.plan_rollout(metric,mode) VALUES('orders','enforce') ON CONFLICT(metric) DO UPDATE SET mode='enforce'`)
		exec(`INSERT INTO tezroq.plan_overrides(organization_id,store_id,metric,amount,starts_at,ends_at,reason,actor_id) SELECT organization_id,store_id,'orders',0,clock_timestamp(),now()+interval '1 hour','Test',user_id FROM tezroq.memberships WHERE store_id=$1 LIMIT 1`, shop)
		if out := call(buyer, "POST", "shop/holat/me/quotes/"+id+"/accept", "", `{"version":1}`, 409, "ORDER_UNAVAILABLE"); out["plan"] != nil {
			t.Fatal(out)
		}
		exec(`DELETE FROM tezroq.plan_rollout`)
		exec(`UPDATE tezroq.plan_overrides SET ends_at=clock_timestamp(),version=version+1,change_reason='Test' WHERE store_id=$1 AND ends_at>clock_timestamp()`, shop)
		order := call(buyer, "POST", "shop/holat/me/quotes/"+id+"/accept", "", `{"version":1}`, 200)["order_id"].(string)
		var valid bool
		must(admin.QueryRow(ctx, `SELECT abs(extract(epoch FROM(r.expires_at-h.created_at))-86400)<1 FROM tezroq.orders o JOIN tezroq.reservations r ON r.id=o.reservation_id JOIN tezroq.order_history h ON h.order_id=o.id AND h.version=1 WHERE o.id=$1`, order).Scan(&valid))
		if !valid {
			t.Fatal("D09/D24 individual does not have a 24h payment deadline")
		}
		return order
	}
	expireHold := func(id string) {
		exec(`UPDATE tezroq.reservations SET expires_at=now()-interval '1 second' WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, id)
		must(inventory.Sweep(ctx, wp))
	}
	for _, timing := range []string{"advance", "full"} {
		extra := `"advance_percent":30,"advance_basis":"total"`
		if timing == "full" {
			extra = `"advance_percent":100`
		}
		order := acceptIndividual(draftIndividual("unpaid-"+timing, timing, extra))
		// Simulate 16 minutes elapsed; the 24-hour deadline is still ahead.
		exec(`UPDATE tezroq.reservations SET expires_at=now()+interval '23 hours 44 minutes' WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, order)
		must(inventory.Sweep(ctx, wp))
		call(buyer, "GET", history+order, "", "", 200, `"status":"pending"`)
		call(buyer, "POST", history+order+"/payment-attempts", "attempt-"+timing, `{}`, 201)
		expireHold(order)
		var released bool
		must(admin.QueryRow(ctx, `SELECT o.status='cancelled' AND r.status='released' FROM tezroq.orders o JOIN tezroq.reservations r ON r.id=o.reservation_id WHERE o.id=$1`, order).Scan(&released))
		if !released {
			t.Fatal("unpaid individual hold was not released after its own deadline")
		}
	}
	// D23: both the original 24-hour hold and an expired one use the same
	// one-time retry grant, without introducing an ordinary transfer timer.
	for i, elapsed := range []bool{false, true} {
		key := fmt.Sprintf("individual-retry-%d", i)
		extra := `"advance_percent":30,"advance_basis":"merchandise"`
		if elapsed {
			extra = `"advance_percent":0,"advance_basis":"total","advance_fixed_minor":"9000000"`
		}
		q := draftIndividual(key, "advance", extra)
		order := acceptIndividual(q)
		call(buyer, "GET", history+order, "", "", 200, `"due_minor":"9000000"`)
		a := call(buyer, "POST", history+order+"/payment-attempts", key, `{}`, 201)["attempt_id"].(string)
		check(send(buyer, "POST", history+order+"/payment-attempts/"+a+"/receipt", "", "image/png", receiptImage(uint8(175+i))), 201)
		if elapsed {
			expireHold(order)
		}
		var before time.Time
		must(admin.QueryRow(ctx, `SELECT expires_at FROM tezroq.reservations WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, order).Scan(&before))
		call(owner, "POST", seat+"/payment-receipts/"+a+"/review", "", `{"decision":"rejected","reason":"Bankda tushum yo‘q","no_money_confirmed":true}`, 200, `"retry_until":`)
		var correct bool
		must(admin.QueryRow(ctx, `SELECT r.status='active' AND g.automatic AND g.previous_deadline=$2 AND r.expires_at=g.deadline
 AND (CASE WHEN $3::bool THEN abs(extract(epoch FROM(g.deadline-g.granted_at))-3600)<1 ELSE g.deadline=$2 END)
 FROM tezroq.transfer_retry_grants g JOIN tezroq.orders o ON o.id=g.order_id JOIN tezroq.reservations r ON r.id=o.reservation_id WHERE o.id=$1`, order, before, elapsed).Scan(&correct))
		if !correct {
			t.Fatal("D23 retry shortened the original individual hold or failed to extend expired one")
		}
		call(buyer, "POST", history+order+"/payment-attempts", key+"-retry", `{}`, 201, `"amount_minor":"9000000"`)
		expireHold(order)
	}
	// D16 uses the full 320 000 base, with 96 000 required in two receipts.
	under := acceptIndividual(draftIndividual("partial-individual", "advance", `"advance_percent":30,"advance_basis":"total"`))
	call(buyer, "GET", history+under, "", "", 200, `"due_minor":"9600000"`, `"remaining_minor":"32000000"`)
	call(buyer, "GET", history+under, "", "", 200, `"requested_date":`, `"ready_at":`, `"scheduled":true`, `"custom_lines":`)
	call(owner, "GET", seat+"/orders/"+under, "", "", 200, `"requested_date":`, `"ready_at":`, `"scheduled":true`, `"custom_lines":`)
	call(owner, "POST", seat+"/orders/"+under+"/transitions", "early-individual", `{"expected_version":1,"status":"confirmed","reason":"early"}`, 409)
	actualProof := func(key, amount string, pixel uint8) {
		at := call(buyer, "POST", history+under+"/payment-attempts", key, `{}`, 201)["attempt_id"].(string)
		check(send(buyer, "POST", history+under+"/payment-attempts/"+at+"/receipt", "", "image/png", receiptImage(pixel)), 201)
		call(owner, "POST", seat+"/payment-receipts/"+at+"/review", "", fmt.Sprintf(`{"decision":"accepted","reference":%q,"received_minor":%q}`, key, amount), 200)
	}
	actualProof("D16-IND-90", "9000000", 190)
	expireHold(under)
	call(buyer, "GET", history+under, "", "", 200, `"due_minor":"600000"`, `"paid_minor":"9000000"`, `"remaining_minor":"23000000"`)
	var preserved bool
	must(admin.QueryRow(ctx, `SELECT o.status='pending' AND r.status='active' AND NOT EXISTS(SELECT FROM tezroq.production_tasks WHERE order_id=o.id) FROM tezroq.orders o JOIN tezroq.reservations r ON r.id=o.reservation_id WHERE o.id=$1`, under).Scan(&preserved))
	if !preserved {
		t.Fatal("D16 partial credit lost capacity or opened production too early")
	}
	// An expired-but-protected order must still occupy its capacity in the
	// seller calendar and in a second attempted offer, not only on confirmation.
	var protectedInquiry string
	must(admin.QueryRow(ctx, `SELECT inquiry_id::text FROM tezroq.quotes WHERE order_id=$1`, under).Scan(&protectedInquiry))
	call(owner, "GET", seat+"/quote-inquiries/"+protectedInquiry+"/offer", "", "", 200, `"available":0`)
	competing := call(otherBuyer, "POST", qpath, "protected-slot-inquiry", `{"text":"Boshqa buyurtma","lines":[]}`, 200)["id"].(string)
	competingDraft := fmt.Sprintf(`{"expected_version":0,"lines":[{"name":"Tort","quantity":1,"unit_minor":"30000000","discount_minor":"0"}],"fulfillment":"delivery","address":"Navoiy 2","phone":"+998901112233","delivery_minor":"2000000","ready_at":%q,"slot_id":%q,"slot_units":1,"payment_method":"transfer","timing":"advance","advance_percent":30}`, slotTime.UTC().Format(time.RFC3339Nano), slotID)
	call(owner, "POST", seat+"/quote-inquiries/"+competing+"/offer", "", competingDraft, 409, "CAPACITY_UNAVAILABLE")
	actualProof("D16-IND-6", "600000", 191)
	call(buyer, "GET", history+under, "", "", 200, `"due_minor":"0"`, `"paid_minor":"9600000"`, `"remaining_minor":"22400000"`)
	var v int
	must(admin.QueryRow(ctx, `SELECT max(version) FROM tezroq.order_history WHERE order_id=$1`, under).Scan(&v))
	// A nominally rebookable hold still cannot confirm into a past slot.
	exec(`UPDATE tezroq.calendar_slots SET starts_at=now()-interval '1 hour' WHERE id=$1`, slotID)
	call(owner, "POST", seat+"/orders/"+under+"/transitions", "past-slot", fmt.Sprintf(`{"expected_version":%d,"status":"confirmed","reason":"test past slot"}`, v), 409)
	must(admin.QueryRow(ctx, `SELECT o.status='pending' AND NOT EXISTS(SELECT FROM tezroq.production_tasks WHERE order_id=o.id) FROM tezroq.orders o WHERE o.id=$1`, under).Scan(&preserved))
	if !preserved {
		t.Fatal("past slot opened production")
	}
	exec(`UPDATE tezroq.calendar_slots SET starts_at=$2 WHERE id=$1`, slotID, slotTime.Add(time.Hour))
	call(owner, "POST", seat+"/orders/"+under+"/transitions", "changed-slot", fmt.Sprintf(`{"expected_version":%d,"status":"confirmed","reason":"changed agreed slot"}`, v), 409, "AGREED_DATE_PASSED")
	exec(`UPDATE tezroq.calendar_slots SET starts_at=$2 WHERE id=$1`, slotID, slotTime)
	move(under, "confirmed", v)
	must(admin.QueryRow(ctx, `SELECT o.status='confirmed' AND r.status='confirmed' AND (SELECT count(*)=1 FROM tezroq.production_tasks WHERE order_id=o.id) FROM tezroq.orders o JOIN tezroq.reservations r ON r.id=o.reservation_id WHERE o.id=$1`, under).Scan(&preserved))
	if !preserved {
		t.Fatal("D16 full advance did not open precisely one production task")
	}
	var task string
	must(admin.QueryRow(ctx, `SELECT id::text FROM tezroq.production_tasks WHERE order_id=$1`, under).Scan(&task))
	call(owner, "GET", seat+"/orders/"+under, "", "", 200, `"production":`, `"status":"queued"`, `"order_confirmed"`)
	move(under, "processing", v+1)
	call(owner, "POST", seat+"/orders/"+under+"/transitions", "premature-ready", fmt.Sprintf(`{"expected_version":%d,"status":"ready","reason":"test early"}`, v+2), 409, "PRODUCTION_NOT_READY")
	taskPath := seat + "/production-tasks/" + task + "/transitions"
	makeMove := func(version int, status, reason string, code int) {
		call(owner, "POST", taskPath, "", fmt.Sprintf(`{"expected_version":%d,"status":%q,"reason":%q}`, version, status, reason), code)
	}
	makeMove(1, "active", "", 200)
	makeMove(1, "active", "", 200) // same action after a lost response
	makeMove(2, "review", "", 200)
	makeMove(3, "active", "", 422)
	makeMove(3, "active", "O‘lcham qayta tekshirildi", 200)
	makeMove(4, "review", "", 200)
	makeMove(5, "ready", "", 200)
	var historyOK bool
	must(admin.QueryRow(ctx, `SELECT count(*)=6 AND count(*) FILTER(WHERE reason='O‘lcham qayta tekshirildi')=1 FROM tezroq.production_task_history WHERE task_id=$1`, task).Scan(&historyOK))
	if !historyOK {
		t.Fatal("production history was duplicated or lost")
	}
	call(owner, "GET", seat+"/orders/"+under, "", "", 200, `"production":`, "O‘lcham qayta tekshirildi")
	buyerView := call(buyer, "GET", history+under, "", "", 200)
	if _, visible := buyerView["production"]; visible {
		t.Fatal("internal production reason exposed to buyer")
	}
	move(under, "ready", v+2)
	methods("transfer", transfer+4, false)

	// Back on direct orders the older API sees an open store again. When it
	// closes the store, the store is paused here too.
	call(owner, "PATCH", seat+"/settings", "", fmt.Sprintf(`{"expected_version":%d,"schema_version":1,"layers":{"storefront":{"color":"#b83a14","open":false,"require_name":true,"require_phone":true,"pickup_address":"Navoiy 1","pickup_hours":"09:00"}}}`,
		count(`SELECT max(version) FROM tezroq.settings_versions WHERE store_id=$1`)), 200)
	sell(1, `{"path":"direct","pickup":true,"payments":[{"method":"cash","timing":"receipt","fulfillments":["pickup"]}]}`, "direct")
	mirror(true)
	exec(old, shop, "false")
	call(owner, "GET", read, "", "", 200, `"state":"paused"`, fmt.Sprintf(`"version":%d`, version))
	set("live", `"accepts":{"inquiries":false,"offers":false,"orders":true}`)
	mirror(true)

	// The panel does not call a broken service ready. The state stays.
	methods("cash", 0, false)
	broken := call(owner, "GET", read, "", "", 200, `"state":"live"`, `"orders":false`, "METHOD_OFF")
	if !slices.Contains(broken["missing"].(map[string]any)["live"].([]any), any("sales_policy")) {
		t.Fatalf("broken terms look ready: %v", broken)
	}
	set("paused")
	call(owner, "POST", read, "", fmt.Sprintf(`{"expected_version":%d,"state":"live"}`, version), 422, "STORE_NOT_READY", `"sales_policy"`)
	methods("cash", 1, true)
	set("live")

	// The pause waits for a checkout in progress, so no order appears after it.
	tx, err := pool.Begin(ctx)
	must(err)
	_, err = tx.Exec(ctx, `SELECT set_config('app.organization_id',$1,true),set_config('app.store_id',$2,true)`, org, shop)
	must(err)
	held, err := store.HoldSales(ctx, tx, org, shop)
	if err != nil || !held.Orders() {
		t.Fatalf("the live store: %+v %v", held, err)
	}
	done := make(chan int, 1)
	go func() {
		done <- send(owner, "POST", read, "", "application/json", fmt.Sprintf(`{"expected_version":%d,"state":"paused"}`, version)).Code
	}()
	select {
	case code := <-done:
		t.Fatalf("the pause did not wait: %d", code)
	case <-time.After(300 * time.Millisecond):
	}
	must(tx.Commit(ctx))
	if code := <-done; code != 200 {
		t.Fatalf("the pause after the checkout: %d", code)
	}
	version++
	set("live")

	// Hiding changes only the menu. Turning a module on shows it again.
	hide := func(c caller, list string, status int, contains ...string) {
		t.Helper()
		call(c, "PUT", read+"/sections", "", `{"hidden":`+list+`}`, status, contains...)
	}
	hide(seller, `["messages"]`, 403)
	hide(owner, `["orders"]`, 422, "hidden")
	hide(owner, `["messages","messages"]`, 422, "hidden")
	hide(owner, `null`, 422, "hidden")
	hide(owner, `["messages","inventory"]`, 200, `{"key":"messages","hidden":true,"new_work":false,"open":3}`, `{"key":"inventory","hidden":true,"new_work":null,"open":0}`, `"state":"live"`)
	call(owner, "GET", "stores", "", "", 200, `"hidden_sections":["messages","inventory"]`)
	call(caller{cookie: "state-stranger"}, "GET", "stores", "", "", 200)
	call(owner, "PUT", seat+"/sales-policy/draft", "", `{"expected_version":2,"terms":{"path":"direct","pickup":true,"consultation":true,"payments":[{"method":"cash","timing":"receipt","fulfillments":["pickup"]}]}}`, 200)
	call(owner, "POST", seat+"/sales-policy/activate", "", `{"expected_version":3}`, 200)
	call(owner, "GET", read, "", "", 200, `{"key":"messages","hidden":false,"new_work":true`, `{"key":"inventory","hidden":true`)

	// Each change names its actor, and nobody changes the history.
	if n := count(`SELECT count(*) FROM tezroq.audit_log WHERE store_id=$1 AND resource='sales_states' AND action='INSERT' AND actor_id='` + users["owner"] + `'`); n != version {
		t.Fatalf("%d audit entries for %d changes", n, version)
	}
	for _, sql := range []string{`UPDATE tezroq.sales_states SET state='live'`, `DELETE FROM tezroq.sales_states`, `DELETE FROM tezroq.store_panels`} {
		if _, err = pool.Exec(ctx, sql); !errors.As(err, &refused) || refused.Code != "42501" {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	var visible int
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, users["stranger"], other, foreign); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.sales_states)+(SELECT count(*) FROM tezroq.store_panels)`).Scan(&visible)
	}))
	if visible != 0 {
		t.Fatalf("another tenant sees %d rows", visible)
	}

	// A05/C16: duplicate Mini App send is one inbound message, with immutable
	// server-resolved cart, and no business commitment. The same cart can order.
	inquiries := "shop/holat/me/chat/inquiries"
	question := fmt.Sprintf(`{"text":"Qachon tayyor?","lines":[{"variant_id":%q,"quantity":"1"}]}`, variant)
	before = business()
	qBefore := questions()
	moneyStock := func() string {
		var v string
		must(admin.QueryRow(ctx, `SELECT concat_ws('/',(SELECT coalesce(sum(amount_minor),0) FROM tezroq.journal_entries WHERE store_id=$1),(SELECT sum(reserved) FROM tezroq.stock_balances WHERE store_id=$1))`, shop).Scan(&v))
		return v
	}
	oldMoneyStock := moneyStock()
	ch := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { ch <- send(buyer, "POST", inquiries, "question-1", "application/json", question) }()
	}
	a, b := check(<-ch, 200), check(<-ch, 200)
	if a["id"] != b["id"] || a["conversation_id"] != b["conversation_id"] || questions() != qBefore+1 || business() != before || moneyStock() != oldMoneyStock {
		t.Fatal("A05 concurrent inquiry changed business or duplicated chat")
	}
	questionID := a["id"].(string)
	conv := a["conversation_id"].(string)
	call(buyer, "POST", inquiries, "question-1", strings.Replace(question, "Qachon tayyor?", "Boshqa", 1), 409, "IDEMPOTENCY_KEY_REUSED")
	call(owner, "POST", inquiries, "fake-seller", question, 401)
	call(owner, "GET", seat+"/chats/"+conv+"/messages", "", "", 200, questionID, "Qachon tayyor?", "inquiry_cart", "Tort")
	call(caller{cookie: "state-stranger"}, "GET", seat+"/chats/"+conv+"/messages", "", "", 404)
	linkedBody := strings.TrimSuffix(order("cash", price("cash")), "}") + `,"inquiry_id":"` + questionID + `"}`
	made := call(buyer, "POST", "shop/holat/checkout", "inquiry-cart", linkedBody, 201)["order_id"].(string)
	call(buyer, "POST", "shop/holat/checkout", "inquiry-cart", linkedBody, 200, made)
	var linked bool
	must(admin.QueryRow(ctx, `SELECT (SELECT order_id=$2 FROM tezroq.chat_messages WHERE id=$1) AND (SELECT count(*)=1 FROM tezroq.orders WHERE id=$2) AND (SELECT count(*)=1 FROM tezroq.reservations WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$2))`, questionID, made).Scan(&linked))
	if !linked {
		t.Fatal("C16 no one-to-one cart order link")
	}
	call(owner, "GET", seat+"/chats/"+conv+"/messages", "", "", 200, questionID, made)
	// A30: resolving/reopening the conversation never reopens a completed order.
	call(owner, "PATCH", seat+"/chats/"+conv, "", `{"status":"resolved"}`, 200)
	call(buyer, "POST", inquiries, "new-after-close", question, 200)
	call(owner, "GET", seat+"/orders/"+cashOrder, "", "", 200, `"status":"completed"`)
	// D14: the direct + consultation mode only offers questions and purchases.
	call(owner, "POST", seat+"/quotes", "", inquiry, 409, "OFFERS_CLOSED")
	call(owner, "POST", seat+"/quotes/"+request+"/versions", "", offer(1), 409)
	// New active quote protects its mode. The actual order from an older quote is unchanged.
	sell(3, `{"path":"quote","consultation":true}`, "quote")
	liveQuote := call(owner, "POST", seat+"/quotes", "", inquiry, 201)["id"].(string)
	call(owner, "POST", seat+"/quotes/"+liveQuote+"/versions", "", offer(0), 201)
	call(owner, "GET", seat+"/sales-policy", "", "", 200, `"open_offers"`, liveQuote)
	call(owner, "PUT", seat+"/sales-policy/draft", "", `{"expected_version":4,"terms":{"path":"direct","pickup":true,"consultation":true,"payments":[{"method":"cash","timing":"receipt","fulfillments":["pickup"]}]}}`, 200)
	call(owner, "POST", seat+"/sales-policy/activate", "", `{"expected_version":5}`, 409, "ACTIVE_OFFERS")
	exec(`UPDATE tezroq.quote_versions SET valid_until=now()-interval '1 minute' WHERE quote_id=$1`, liveQuote)
	call(owner, "POST", seat+"/sales-policy/activate", "", `{"expected_version":5}`, 200)
	call(owner, "POST", seat+"/quotes/"+liveQuote+"/versions", "", offer(1), 409, "OFFERS_CLOSED")
	call(owner, "POST", seat+"/quotes/"+liveQuote+"/accept", "", `{"version":1}`, 409, "OFFERS_CLOSED")
	// B05: inquiries-only permits questions, not paying or making a priced offer.
	// SetPath changes the state revision twice above.
	version++
	set("inquiries_only")
	before = business()
	oldMoneyStock = moneyStock()
	call(buyer, "POST", inquiries, "only-question", question, 200)
	call(buyer, "POST", "shop/holat/checkout", "not-a-sale", linkedBody, 409, "STORE_CLOSED")
	call(owner, "POST", seat+"/quotes/"+liveQuote+"/versions", "", offer(1), 409, "OFFERS_CLOSED")
	if business() != before || moneyStock() != oldMoneyStock {
		t.Fatal("B05 inquiry created business commitment")
	}
}

// Stores that sold by a quote before the states stay closed for the previous
// release, also after a rollback of the migration.
func TestSalesStatesRollback(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL for a disposable PostgreSQL cluster")
	}
	const org, user = "10000000-0000-4000-8000-0000000e6001", "30000000-0000-4000-8000-0000000e6001"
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
	name := fmt.Sprintf("states_%d", time.Now().UnixNano())
	must(execOK(admin.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate")))
	defer func() { _, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)") }()
	u, err := url.Parse(dsn)
	must(err)
	u.Path = "/" + name
	super, err := pgx.Connect(ctx, u.String())
	must(err)
	defer super.Close(ctx)
	u.User = url.User(Migrator)
	pool, err := Open(ctx, u.String(), Migrator, "1", 2*time.Second)
	must(err)
	defer pool.Close()
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	files, err := fs.Sub(migrations, "migrations")
	must(err)
	p, err := goose.NewProvider(goose.DialectPostgres, db, files)
	must(err)
	_, err = p.UpTo(ctx, 78)
	must(err)
	// "a" has no settings, "b" has a plain open version, "c" is already closed
	// and "d" sells directly.
	shops := map[string]string{}
	must(execOK(super.Exec(ctx, `INSERT INTO tezroq.organizations(id,name) VALUES ($1,'rollback')`, org)))
	must(execOK(super.Exec(ctx, `INSERT INTO tezroq.users(id,email) VALUES ($1,'rollback@example.org')`, user)))
	for i, slug := range []string{"a", "b", "c", "d"} {
		id := fmt.Sprintf("20000000-0000-4000-8000-0000000e600%d", i)
		shops[slug] = id
		must(execOK(super.Exec(ctx, `INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)`, org, id, "rollback-"+slug)))
		path := "quote"
		if slug == "d" {
			path = "direct"
		}
		must(execOK(super.Exec(ctx, `INSERT INTO tezroq.sales_policies(organization_id,store_id,version,terms,actor_id,activated_at) VALUES ($1,$2,1,jsonb_build_object('path',$4::text),$3,now())`, org, id, user, path)))
		if slug != "a" {
			must(execOK(super.Exec(ctx, `INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id)
 VALUES ($1,$2,1,1,jsonb_build_object('made_to_order',true,'storefront',jsonb_build_object('color','#126755','logo','','open',$4::bool,'require_name',true,'require_phone',false,'product_link','','description','matn')),$3)`, org, id, user, slug != "c")))
		}
	}
	look := func(slug string) (got string) {
		t.Helper()
		must(super.QueryRow(ctx, `SELECT coalesce((SELECT concat_ws(' ',version,layers->'storefront'->>'open',layers->'storefront'->>'description',layers->>'made_to_order') FROM tezroq.settings_versions WHERE store_id=$1 ORDER BY version DESC LIMIT 1),'none')`, shops[slug]).Scan(&got))
		return got
	}
	verify := func(step string, want map[string]string) {
		t.Helper()
		for slug, text := range want {
			if got := look(slug); got != text {
				t.Fatalf("%s: store %s has %q, want %q", step, slug, got, text)
			}
		}
	}
	closed := map[string]string{"a": "1 false", "b": "2 false matn true", "c": "1 false matn true", "d": "1 true matn true"}
	must(Migrate(ctx, pool))
	verify("up", closed)
	var live string
	must(super.QueryRow(ctx, `SELECT string_agg(s.slug||':'||x.state,',' ORDER BY s.slug) FROM tezroq.sales_states x JOIN tezroq.stores s ON s.id=x.store_id`).Scan(&live))
	if live != "rollback-a:live,rollback-b:live" {
		t.Fatalf("states after the migration: %s", live)
	}
	_, err = p.DownTo(ctx, 78)
	must(err)
	verify("down", closed)
	var exists bool
	must(super.QueryRow(ctx, `SELECT to_regclass('tezroq.sales_states') IS NOT NULL OR to_regclass('tezroq.store_panels') IS NOT NULL OR to_regproc('tezroq.keep_quote_closed') IS NOT NULL
 OR EXISTS (SELECT FROM tezroq.permissions WHERE code='store.sales_manage')`).Scan(&exists))
	if exists {
		t.Fatal("Down leaves its objects")
	}
	must(Migrate(ctx, pool))
	verify("second up", closed)
}
