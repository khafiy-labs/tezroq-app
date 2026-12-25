package database

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	urlpkg "net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/setup"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/onboarding"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/pressly/goose/v3"
)

// checkLaunch takes one store through the opening flow. The server finds the
// step in the data of the store, and the launch happens one time.
func checkLaunch(t *testing.T, p *pgxpool.Pool, url string) {
	checkLaunchFlow(t, p, url, false)
}

func checkLaunchFlow(t *testing.T, p *pgxpool.Pool, url string, firstSale bool) {
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot inspect disposable database")
	}
	defer admin.Close(ctx)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := admin.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	for _, user := range []string{"owner", "manager", "seller"} {
		sum := sha256.Sum256([]byte("launch-" + user))
		exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email',$2)", sum[:], "launch-"+user+"@example.org")
	}
	stores := store.Handler{DB: p, Origin: platOrigin, Chat: true}
	const token = "9861:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	telegram := &fakeTelegram{secrets: map[string]string{}, fail: map[string]int{}, hooks: map[string]string{}, menus: map[string]string{}, managedNames: map[string]string{"9861": "launch_atlas_bot"}}
	bots := &bot.Service{DB: p, Key: bot.NewKey(), Origin: platOrigin, Shared: 9860, Transport: telegram}
	chats := &chat.Service{On: true, Bots: bots}
	service := login.Service{DB: p, Origin: platOrigin, BotBuyer: func(ctx context.Context, id, raw string, now time.Time) (login.Account, []byte, error) {
		return bots.Buyer(ctx, bot.ParseID(id), raw, now)
	}}
	router := chi.NewRouter()
	router.Use(middleware.RequestID)
	stores.Register(router)
	policy.Register(router, stores, true, true)
	setup.Register(router, stores, true)
	onboarding.Register(router, stores, "example.org", "admin.example.org", true)
	catalog.Register(router, stores)
	cart.Register(router, stores, chats.OrderStatus)
	payment.Register(router, stores, payment.Sandbox{})
	bot.Register(router, stores, bots)
	chat.Register(router, stores, chats)
	service.Register(router)
	router.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(p, "9860", "fixture-only", bots, chats))
	inventory.Register(router, stores)
	router.Post("/api/v1/organizations", organization.Create(p, platOrigin))
	send := func(user, method, path, body, match string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		req.Header.Set("Origin", platOrigin)
		if strings.HasSuffix(path, "inventory/movements") {
			req.Header.Set("Idempotency-Key", "launch-stock")
		}
		if match != "" {
			req.Header.Set("If-Match", match)
		}
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "launch-" + user})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	call := func(user, method, path, body string, want int, contains ...string) string {
		t.Helper()
		w := send(user, method, path, body, "")
		if w.Code != want {
			t.Fatalf("%s %s as %s: got %d want %d: %s", method, path, user, w.Code, want, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("%s %s as %s: missing %s in %s", method, path, user, part, w.Body)
			}
		}
		return w.Body.String()
	}
	patch := func(path, body string) {
		t.Helper()
		if w := send("owner", "PATCH", path, body, parseVersion(t, call("owner", "GET", path, "", 200))); w.Code != 200 {
			t.Fatalf("PATCH %s: %d %s", path, w.Code, w.Body)
		}
	}
	id := func(body, key string) string {
		t.Helper()
		var row map[string]any
		if err := json.Unmarshal([]byte(body), &row); err != nil {
			t.Fatal(err)
		}
		value, _ := row[key].(string)
		if value == "" {
			t.Fatalf("no %s in %s", key, body)
		}
		return value
	}
	shop := id(call("owner", "POST", "organizations", `{"name":"Launch Atlas","industry":"clothing"}`, 201), "store_id")
	seat := "stores/" + shop
	type flow struct {
		Version  int64   `json:"version"`
		Launched *string `json:"launched_at"`
		Step     *string `json:"step"`
		Answers  map[string]any
		Steps    []struct {
			Key     string   `json:"key"`
			Ready   bool     `json:"ready"`
			Issues  []string `json:"issues"`
			Product string   `json:"product_id"`
		} `json:"steps"`
	}
	look := func() (f flow) {
		t.Helper()
		if err := json.Unmarshal([]byte(call("owner", "GET", seat+"/setup", "", 200)), &f); err != nil || len(f.Steps) != 4 {
			t.Fatal("no steps", err)
		}
		return f
	}
	// at checks the current step and what it lacks. The steps before it are ready.
	at := func(step string, issues ...string) flow {
		t.Helper()
		f := look()
		if f.Step == nil || *f.Step != step || f.Launched != nil {
			t.Fatalf("want %s, got %+v", step, f)
		}
		for _, s := range f.Steps {
			if s.Key == step {
				if !slices.Equal(s.Issues, issues) || s.Ready != (len(issues) == 0) {
					t.Fatalf("%s lacks %v, want %v", step, s.Issues, issues)
				}
				return f
			}
			if !s.Ready {
				t.Fatalf("%s is not ready before %s", s.Key, step)
			}
		}
		t.Fatalf("no step %s", step)
		return f
	}
	launched := func(user string, want bool) {
		t.Helper()
		call(user, "GET", "stores", "", 200, fmt.Sprintf(`"launched":%t`, want))
	}

	at("store", "PREPARATION_REQUIRED", "PURCHASE_REQUIRED", "ADDRESS_REQUIRED")
	launched("owner", false)
	call("owner", "PUT", seat+"/setup", `{"expected_version":1,"answers":{"industry":"clothing","preparation":"ready","purchase":"self"}}`, 200, `"step":"store"`)
	at("store", "FINISH_REQUIRED", "ADDRESS_REQUIRED")
	call("owner", "POST", seat+"/setup/finish", `{"expected_version":2}`, 200)
	at("store", "ADDRESS_REQUIRED")
	call("owner", "POST", seat+"/onboarding/v2", `{"action":"claim","slug":"launch-atlas"}`, 200)
	at("product", "PRODUCT_REQUIRED")

	category := id(call("owner", "POST", seat+"/categories", `{"name":"Futbolkalar"}`, 201), "id")
	// KHA-216: both cleanup actions work before opening, with ordinary catalog
	// permissions/version checks and no bypass of the readiness gate. Keep the
	// extra fixtures in the isolated first-sale database only.
	if firstSale {
		temp := id(call("owner", "POST", seat+"/products", `{"category":"`+category+`","name":"TEST draft","unit":"dona","variants":[{}]}`, 201), "id")
		path := seat + "/products/" + temp
		if w := send("owner", "DELETE", path, "", parseVersion(t, call("owner", "GET", path, "", 200))); w.Code != 200 {
			t.Fatalf("delete unopened product: %d %s", w.Code, w.Body)
		}
		at("product", "PRODUCT_REQUIRED")
		temp = id(call("owner", "POST", seat+"/products", `{"category":"`+category+`","name":"TEST archive","unit":"dona","variants":[{}]}`, 201), "id")
		path = seat + "/products/" + temp
		var made struct {
			Variants []struct {
				ID string `json:"id"`
			} `json:"variants"`
		}
		if err := json.Unmarshal([]byte(call("owner", "GET", path, "", 200)), &made); err != nil || len(made.Variants) != 1 {
			t.Fatal("temporary product variant", err)
		}
		patch(seat+"/variants/"+made.Variants[0].ID, `{"price_minor":"10000000"}`)
		patch(path, `{"status":"published"}`)
		at("sales", "FULFILLMENT_REQUIRED")
		patch(path, `{"status":"archived"}`)
		if f := at("product", "PRODUCT_REQUIRED"); f.Steps[1].Product != "" {
			t.Fatal("archived product remained in onboarding", f.Steps[1])
		}
		launched("owner", false)
	}
	product := id(call("owner", "POST", seat+"/products", `{"category":"`+category+`","name":"Oq M futbolka","unit":"dona","variants":[{"options":{"Rang":"Oq","O‘lcham":"M"}}]}`, 201), "id")
	if f := at("product", "PRODUCT_NOT_ON_SALE"); f.Steps[1].Product != product {
		t.Fatalf("the flow continues with product %q", f.Steps[1].Product)
	}
	var row struct {
		Variants []struct {
			ID string `json:"id"`
		} `json:"variants"`
	}
	if err := json.Unmarshal([]byte(call("owner", "GET", seat+"/products/"+product, "", 200)), &row); err != nil || len(row.Variants) != 1 {
		t.Fatal("no variant", err)
	}
	patch(seat+"/variants/"+row.Variants[0].ID, `{"price_minor":"8500000"}`)
	patch(seat+"/products/"+product, `{"status":"published"}`)
	at("sales", "FULFILLMENT_REQUIRED")

	// The owner corrects the first step after the finish. The sales policy
	// follows, and a quote store also needs a way to receive and to pay.
	call("owner", "PUT", seat+"/setup", `{"expected_version":2,"answers":{"industry":"flowers"}}`, 422, "SETUP_INCOMPLETE", `"purchase"`)
	call("owner", "PUT", seat+"/setup", `{"expected_version":2,"answers":{"industry":"flowers","preparation":"both","purchase":"quote"}}`, 200, `"purchase":"quote"`)
	call("owner", "GET", seat+"/sales-policy/v2", "", 200, `"version":2`, `"draft":null`, `"path":"quote"`)
	at("sales", "FULFILLMENT_REQUIRED")
	call("owner", "PUT", seat+"/setup", `{"expected_version":2,"answers":{"industry":"flowers","preparation":"both","purchase":"quote"}}`, 200, `"version":3`)
	call("owner", "PUT", seat+"/setup", `{"expected_version":3,"answers":{"industry":"flowers","preparation":"both","purchase":"both"}}`, 200, `"purchase":"both"`)
	call("owner", "GET", seat+"/sales-policy/v2", "", 200, `"version":3`)

	// A change of the path in the panel becomes the answer.
	terms := `{"expected_version":%d,"terms":{"path":"direct","pickup":true,"payments":[{"method":"cash","timing":"receipt","fulfillments":["pickup"]}]}}`
	call("owner", "PUT", seat+"/sales-policy/v2/draft", fmt.Sprintf(terms, 3), 200)
	if f := at("sales", "PICKUP_POINT_REQUIRED"); f.Answers["purchase"] != "self" {
		t.Fatalf("the answer is %v", f.Answers["purchase"])
	}
	call("owner", "PATCH", seat+"/settings", `{"expected_version":1,"schema_version":1,"layers":{"storefront":{"color":"#b83a14","open":false,"require_name":true,"require_phone":true,"pickup_address":"Navoiy 1","pickup_hours":"09:00-18:00"}}}`, 200)
	at("sales", "TERMS_NOT_ACTIVE")
	call("owner", "POST", seat+"/sales-policy/v2/activate", `{"expected_version":4}`, 200)
	at("telegram", "BOT_REQUIRED")
	exec(`INSERT INTO tezroq.store_bots(organization_id,store_id,bot_id,username,token_cipher,menu_text) SELECT organization_id,id,9861,'launch_atlas_bot','x','Do‘kon' FROM tezroq.stores WHERE id=$1`, shop)
	at("telegram", "BOT_NOT_CONNECTED")
	exec(`UPDATE tezroq.store_bots SET synced_at=now(),sync_error='BOT_TOKEN_REVOKED' WHERE store_id=$1`, shop)
	at("telegram", "BOT_TOKEN_REVOKED")
	exec(`UPDATE tezroq.store_bots SET sync_error='', pending=ARRAY['menu'] WHERE store_id=$1`, shop)
	at("telegram", "BOT_NOT_CONNECTED")
	exec(`UPDATE tezroq.store_bots SET pending='{}' WHERE store_id=$1`, shop)
	at("telegram")
	if firstSale {
		// Replace the deliberately incomplete fixture with the actual bot-owner
		// connection code, confirmed against the isolated Telegram transport.
		exec("DELETE FROM tezroq.store_bots WHERE store_id=$1", shop)
		var preview struct {
			Revision string `json:"revision"`
		}
		if err := json.Unmarshal([]byte(call("owner", "POST", seat+"/bot/preview", fmt.Sprintf(`{"token":%q}`, token), 200)), &preview); err != nil || preview.Revision == "" {
			t.Fatal("bot preview", err)
		}
		call("owner", "PUT", seat+"/bot", fmt.Sprintf(`{"token":%q,"revision":%q}`, token, preview.Revision), 200, `"pending":[]`)
		at("telegram")
	}

	// Two more members of the draft. Neither of them owns it.
	for user, role := range map[string]string{"manager": "admin", "seller": "seller"} {
		sum := sha256.Sum256([]byte("launch-" + user))
		exec(`INSERT INTO tezroq.users(email) VALUES ($1) ON CONFLICT DO NOTHING`, "launch-"+user+"@example.org")
		exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) SELECT s.organization_id,s.id,u.id,$3 FROM tezroq.stores s,tezroq.users u WHERE s.id=$1 AND u.email=$2`, shop, "launch-"+user+"@example.org", role)
		exec(`UPDATE tezroq.sessions SET (organization_id,store_id)=(SELECT organization_id,id FROM tezroq.stores WHERE id=$1) WHERE digest=$2`, shop, sum[:])
		launched(user, false)
	}
	call("seller", "GET", seat+"/setup", "", 403)
	call("manager", "POST", seat+"/sales-state/v2", `{"expected_version":0,"state":"live"}`, 403)

	// The runtime cannot launch a store by hand.
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, "UPDATE tezroq.store_setups SET launched_at=now()"); err == nil || !strings.Contains(err.Error(), "permission denied") {
		t.Fatalf("the runtime changed the launch: %v", err)
	}
	_ = tx.Rollback(ctx)

	version := func() string {
		t.Helper()
		var v int
		if err := admin.QueryRow(ctx, "SELECT coalesce(max(version),0) FROM tezroq.sales_states WHERE store_id=$1", shop).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return fmt.Sprint(v)
	}
	call("owner", "POST", seat+"/sales-state/v2", `{"expected_version":`+version()+`,"state":"inquiries_only"}`, 422, "STORE_NOT_READY")
	call("owner", "POST", seat+"/sales-state/v2", `{"expected_version":`+version()+`,"state":"live"}`, 422, "STORE_NOT_READY", `"product"`)
	var warehouse string
	if err := admin.QueryRow(ctx, "SELECT id::text FROM tezroq.warehouses WHERE store_id=$1 AND is_default", shop).Scan(&warehouse); err != nil {
		t.Fatal(err)
	}
	call("owner", "POST", seat+"/inventory/movements", fmt.Sprintf(`{"kind":"receipt","warehouse_id":%q,"variant_id":%q,"quantity":"5"}`, warehouse, row.Variants[0].ID), 201)

	// A direct API call cannot bypass the setup or configured address.
	exec("UPDATE tezroq.store_onboarding SET address_at=NULL WHERE store_id=$1", shop)
	legacy := call("owner", "GET", seat+"/sales-state", "", 200, `"key":"sales_policy"`)
	if strings.Contains(legacy, `"key":"store_setup"`) || strings.Contains(legacy, `"key":"chat"`) {
		t.Fatal("legacy sales-state exposed new enum keys", legacy)
	}
	call("owner", "POST", seat+"/sales-state", `{"expected_version":`+version()+`,"state":"live"}`, 422, "STORE_NOT_READY", `"sales_policy"`)

	call("owner", "POST", seat+"/sales-state/v2", `{"expected_version":`+version()+`,"state":"live"}`, 422, "STORE_NOT_READY", `"store_setup"`)
	exec("UPDATE tezroq.store_onboarding SET address_at=now() WHERE store_id=$1", shop)
	exec("UPDATE tezroq.store_setups SET completed_at=NULL WHERE store_id=$1", shop)
	call("owner", "POST", seat+"/sales-state/v2", `{"expected_version":`+version()+`,"state":"live"}`, 422, "STORE_NOT_READY", `"store_setup"`)
	exec("UPDATE tezroq.store_setups SET completed_at=now() WHERE store_id=$1", shop)
	call("owner", "POST", seat+"/sales-state/v2", `{"expected_version":`+version()+`,"state":"live"}`, 200, `"state":"live"`)
	var fake int
	if err := admin.QueryRow(ctx, "SELECT count(*) FROM tezroq.bot_test_orders WHERE store_id=$1", shop).Scan(&fake); err != nil || fake != 0 {
		t.Fatal("launch created fake trial", fake, err)
	}

	call("owner", "GET", seat+"/onboarding/v2", "", 200, `"public_url":"https://launch-atlas.example.org"`)
	if got := call("owner", "GET", seat+"/onboarding", "", 200); strings.Contains(got, "public_url") {
		t.Fatal("legacy onboarding exposed unknown field", got)
	}

	public := call("owner", "GET", "shop/launch-atlas", "", 200, `"industry":"flowers"`)
	if strings.Contains(public, `"answers"`) || strings.Contains(public, `"completed_at"`) {
		t.Fatal("private setup leaked", public)
	}

	first := look()
	if first.Launched == nil || first.Step != nil {
		t.Fatalf("after the launch: %+v", first)
	}
	for _, user := range []string{"owner", "manager", "seller"} {
		launched(user, true)
	}
	call("owner", "PUT", seat+"/setup", fmt.Sprintf(`{"expected_version":%d,"answers":{"industry":"other","preparation":"made","purchase":"self"}}`, first.Version), 409, "SETUP_COMPLETED")
	if firstSale {
		checkB23FirstSale(t, admin, router, telegram, shop, product, row.Variants[0].ID, warehouse, token)
	}

	// A pause and a broken bot do not return the store to the flow.
	call("owner", "POST", seat+"/sales-state/v2", `{"expected_version":`+version()+`,"state":"paused"}`, 200)
	if got := call("owner", "GET", seat+"/onboarding/v2", "", 200); strings.Contains(got, "public_url") {
		t.Fatal("paused shop exposes public URL")
	}
	exec(`DELETE FROM tezroq.store_bots WHERE store_id=$1`, shop)
	if later := look(); later.Step != nil || later.Launched == nil || *later.Launched != *first.Launched {
		t.Fatalf("after the pause: %+v", later)
	}
	launched("owner", true)
	// A store that is older than the setup never had a draft.
	exec(`DELETE FROM tezroq.store_setups WHERE store_id=$1`, shop)
	launched("owner", true)
	exec(`DELETE FROM tezroq.chat_messages WHERE store_id=$1`, shop)
	exec(`DELETE FROM tezroq.outbox WHERE store_id=$1`, shop)
}

// TestB23FirstSale owns an independent database: it must not change global
// counts or queue fixtures of the older shared regression suite.
func TestB23FirstSale(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("disposable PostgreSQL required")
	}
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	admin, err := pgx.Connect(ctx, url)
	must(err)
	defer admin.Close(ctx)
	name := fmt.Sprintf("first_sale_%d", time.Now().UnixNano())
	must(execOK(admin.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate")))
	defer func() { _, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)") }()
	u, err := urlpkg.Parse(url)
	must(err)
	u.Path = "/" + name
	u.User = urlpkg.User(Migrator)
	owner, err := Open(ctx, u.String(), Migrator, "1", 2*time.Second)
	must(err)
	must(Migrate(ctx, owner))
	owner.Close()
	u.User = urlpkg.User(API)
	runtime, err := Open(ctx, u.String(), API, "1", 2*time.Second)
	must(err)
	defer runtime.Close()
	u.User = urlpkg.User("postgres")
	checkLaunchFlow(t, runtime, u.String(), true)
}

// checkB23FirstSale connects the newly launched shop's real bot code to a fake
// transport and uses actual signed buyer auth, stock, payment, report and chat paths.
// All values belong to a disposable database; no network or money is involved.
func checkB23FirstSale(t *testing.T, admin *pgx.Conn, router http.Handler, telegram *fakeTelegram, shop, product, variant, warehouse, token string) {
	ctx := t.Context()
	const buyerID = "9861001"
	const buyerPath = "shop/launch-atlas/"
	var cookie string
	send := func(method, path, body, key, who string, extra ...string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		req.Header.Set("Origin", platOrigin)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key)
		if who == "buyer" {
			req.Header.Set("X-Telegram-User", buyerID)
			req.AddCookie(&http.Cookie{Name: "__Host-session", Value: cookie})
		} else if who == "owner" {
			req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "launch-owner"})
		}
		for i := 0; i < len(extra); i += 2 {
			req.Header.Set(extra[i], extra[i+1])
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	check := func(w *httptest.ResponseRecorder, want int, contains ...string) string {
		t.Helper()
		if w.Code != want {
			t.Fatalf("first sale HTTP %d want %d: %s", w.Code, want, w.Body)
		}
		body := w.Body.String()
		for _, part := range contains {
			if !strings.Contains(body, part) {
				t.Fatalf("missing %s in %s", part, body)
			}
		}
		return body
	}
	get := func(path string, want int, contains ...string) string {
		return check(send("GET", path, "", "", "owner"), want, contains...)
	}
	parse := func(raw string) map[string]any {
		t.Helper()
		var data map[string]any
		if err := json.Unmarshal([]byte(raw), &data); err != nil {
			t.Fatal(err)
		}
		return data
	}
	checkStock := func(hand, reserved, free int) {
		t.Helper()
		var h, r, f int
		err := admin.QueryRow(ctx, "SELECT on_hand::int,reserved::int,(on_hand-reserved)::int FROM tezroq.stock_balances WHERE store_id=$1 AND variant_id=$2 AND warehouse_id=$3", shop, variant, warehouse).Scan(&h, &r, &f)
		if err != nil || h != hand || r != reserved || f != free {
			t.Fatalf("stock %d/%d/%d want %d/%d/%d: %v", h, r, f, hand, reserved, free, err)
		}
	}
	var sku string
	var noBarcode bool
	if err := admin.QueryRow(ctx, "SELECT sku,barcode IS NULL FROM tezroq.variants WHERE id=$1", variant).Scan(&sku, &noBarcode); err != nil || sku == "" || !noBarcode {
		t.Fatalf("automatic product code missing or barcode assigned: %v", err)
	}
	checkStock(5, 0, 5)
	public := check(send("GET", buyerPath+"products/"+product, "", "", ""), 200, variant, `"Oq"`, `"M"`)
	if strings.Contains(public, `"sku"`) || strings.Contains(public, `"barcode"`) {
		t.Fatal("buyer product contains internal codes")
	}
	w := send("POST", "webhooks/telegram/9861", `{"update_id":9861001,"message":{"text":"/start","chat":{"id":9861001,"type":"private"},"from":{"id":9861001,"language_code":"uz","first_name":"Ali"}}}`, "", "", "X-Telegram-Bot-Api-Secret-Token", telegram.secrets["9861"])
	check(w, 200, "/?bot=9861")
	raw, _ := json.Marshal(map[string]string{"initData": signedInitData(token, buyerID), "bot": "9861"})
	w = send("POST", "auth/telegram", string(raw), "", "")
	check(w, 204)
	if len(w.Result().Cookies()) != 1 {
		t.Fatal("buyer session missing")
	}
	cookie = w.Result().Cookies()[0].Value
	order := func(revision string) string {
		return `{"lines":[{"variant_id":"` + variant + `","quantity":"1"}],"name":"Sinov mijoz","phone":"901112234"` + options(shop, "cash", "pickup") + `,"pricing_revision":"` + revision + `"}`
	}
	preview := parse(check(send("POST", buyerPath+"checkout/preview", order(""), "", "buyer"), 200, `"total_minor":"8500000"`))
	checkStock(5, 0, 5)
	body := order(preview["pricing_revision"].(string))
	placed := parse(check(send("POST", buyerPath+"checkout", body, "b23-first-sale", "buyer"), 201))
	id := placed["order_id"].(string)
	check(send("POST", buyerPath+"checkout", body, "b23-first-sale", "buyer"), 200, id)
	checkStock(5, 1, 4)
	path := "stores/" + shop + "/orders/" + id
	history := buyerPath + "me/orders/" + id
	check(send("GET", buyerPath+"me/orders", "", "", "buyer"), 200, id)
	check(send("GET", history, "", "", "buyer"), 200, `"paid_minor":"0"`)
	get(path, 200, id)
	move := func(version int, status string, want int) {
		t.Helper()
		req := fmt.Sprintf(`{"expected_version":%d,"status":%q,"reason":"B23 isolated sale"}`, version, status)
		check(send("POST", path+"/transitions", req, "b23-"+status, "owner"), want)
		if want == 200 {
			check(send("POST", path+"/transitions", req, "b23-"+status, "owner"), 200)
		}
	}
	move(1, "confirmed", 200)
	move(2, "ready", 200)
	move(3, "completed", 409)
	move(3, "handed_over", 200)
	checkStock(4, 0, 4)
	check(send("GET", history, "", "", "buyer"), 200, `"paid_minor":"0"`, `"due_minor":"8500000"`)
	move(4, "completed", 409)
	var day string
	if err := admin.QueryRow(ctx, "SELECT (now() AT TIME ZONE time_zone)::date::text FROM tezroq.stores WHERE id=$1", shop).Scan(&day); err != nil {
		t.Fatal(err)
	}
	reportPath := "stores/" + shop + "/reports/sales?day=" + day
	get(reportPath, 200, `"sales_minor":"8500000"`, `"receipts_minor":"0"`)
	cash := `{"amount_minor":"8500000","currency":"UZS","method":"cash","reference":"b23-cash","confirmed":true}`
	for range 2 {
		check(send("POST", path+"/payments", cash, "b23-cash", "owner"), 201)
	}
	move(4, "completed", 200)
	check(send("GET", history, "", "", "buyer"), 200, `"status":"completed"`, `"paid_minor":"8500000"`, `"due_minor":"0"`)
	get(path, 200, `"status":"completed"`, `"paid_minor":"8500000"`)
	get(reportPath, 200, `"sales_minor":"8500000"`, `"receipts_minor":"8500000"`, `"payment_count":1`, `"journal_warning":false`)
	get("stores/"+shop+"/dashboard", 200, `"sales_minor":"8500000"`, `"net_receipts_minor":"8500000"`)
	checkStock(4, 0, 4)
	var payments, handover, receipt, notices int
	err := admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.payments WHERE order_id=$1),
 (SELECT count(*) FROM tezroq.journal_entries WHERE order_id=$1 AND kind='handover'),
 (SELECT count(*) FROM tezroq.journal_entries WHERE order_id=$1 AND kind='receipt'),
 (SELECT count(*) FROM tezroq.chat_messages WHERE order_id=$1 AND direction='out' AND client_key LIKE 'order-status:%' AND bot_id=9861 AND telegram_id=$2)`, id, buyerID).Scan(&payments, &handover, &receipt, &notices)
	if err != nil || payments != 1 || handover != 1 || receipt != 1 || notices != 2 {
		t.Fatalf("first sale: payment/hand/receipt/notices %d/%d/%d/%d: %v", payments, handover, receipt, notices, err)
	}
	t.Log("G02: signed buyer, auto-generated SKU, 5/1/4 then 4/0/4, 85000 UZS sale, 0 then 85000 received, 0 due, two queued bot notices, one receipt; no external calls")
}

// The migration finds the stores that opened before it.
func TestStoreLaunchUpgrade(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("disposable PostgreSQL required")
	}
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	admin, err := pgx.Connect(ctx, url)
	must(err)
	defer admin.Close(ctx)
	name := fmt.Sprintf("launch_upgrade_%d", time.Now().UnixNano())
	must(execOK(admin.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate")))
	defer func() { _, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)") }()
	u, err := urlpkg.Parse(url)
	must(err)
	u.Path = "/" + name
	data, err := pgx.Connect(ctx, u.String())
	must(err)
	defer data.Close(ctx)
	u.User = urlpkg.User(Migrator)
	pool, err := Open(ctx, u.String(), Migrator, "1", 2*time.Second)
	must(err)
	defer pool.Close()
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	files, err := fs.Sub(migrations, "migrations")
	must(err)
	provider, err := goose.NewProvider(goose.DialectPostgres, db, files)
	must(err)
	_, err = provider.UpTo(ctx, 112)
	must(err)
	const org, user = "10000000-0000-4000-8000-000000011301", "30000000-0000-4000-8000-000000011301"
	exec := func(sql string, args ...any) {
		t.Helper()
		must(execOK(data.Exec(ctx, sql, args...)))
	}
	exec("INSERT INTO tezroq.organizations(id,name) VALUES ($1,'launch')", org)
	exec("INSERT INTO tezroq.users(id,email) VALUES ($1,'launch-upgrade@example.org')", user)
	shops := map[string]string{}
	for i, slug := range []string{"never", "draft-state", "opened", "paused", "ordered", "older"} {
		id := fmt.Sprintf("20000000-0000-4000-8000-00000001130%d", i)
		shops[slug] = id
		exec("INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)", org, id, "launch-"+slug)
		if slug != "older" {
			exec("INSERT INTO tezroq.store_setups(organization_id,store_id,answers) VALUES ($1,$2,'{}')", org, id)
			exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id) VALUES ($1,$2,1,1,'{"storefront":{"open":false}}',$3)`, org, id, user)
		}
	}
	exec(`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id) VALUES ($1,$2,1,'draft',$3)`, org, shops["draft-state"], user)
	exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id,created_at) VALUES ($1,$2,2,1,'{"storefront":{"open":true}}',$3,'2026-05-01T00:00:00Z'),($1,$2,3,1,'{"storefront":{"open":false}}',$3,'2026-06-01T00:00:00Z')`, org, shops["opened"], user)
	exec(`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id,created_at) VALUES ($1,$2,1,'live',$3,'2026-07-01T00:00:00Z'),($1,$2,2,'paused',$3,'2026-08-01T00:00:00Z')`, org, shops["paused"], user)
	// Only the row of the order matters here, not its reservation.
	exec("SET session_replication_role=replica")
	exec(`INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total) VALUES ($1,$2,$2,$3,'k','x',$2,'c','UZS',1)`, org, shops["ordered"], user)
	exec("SET session_replication_role=origin")

	verify := func(step string) {
		t.Helper()
		var got string
		must(data.QueryRow(ctx, `SELECT string_agg(s.slug||'='||CASE WHEN u.store_id IS NULL THEN 'none' WHEN u.launched_at IS NULL THEN 'null' WHEN u.launched_at>'2026-07-31' THEN 'set' ELSE to_char(u.launched_at AT TIME ZONE 'UTC','MM-DD') END,' ' ORDER BY s.slug)
 FROM tezroq.stores s LEFT JOIN tezroq.store_setups u ON u.store_id=s.id`).Scan(&got))
		if want := "launch-draft-state=null launch-never=null launch-older=none launch-opened=05-01 launch-ordered=set launch-paused=07-01"; got != want {
			t.Fatalf("%s: got %s", step, got)
		}
		var open string
		must(data.QueryRow(ctx, `SELECT coalesce(string_agg(relname,','),'') FROM pg_class WHERE oid=ANY(ARRAY['tezroq.store_setups','tezroq.sales_states','tezroq.settings_versions','tezroq.orders','tezroq.order_history']::regclass[]) AND NOT (relrowsecurity AND relforcerowsecurity)`).Scan(&open))
		if open != "" {
			t.Fatalf("%s: row security is not forced on %s", step, open)
		}
	}
	_, err = provider.Up(ctx)
	must(err)
	verify("up")
	_, err = provider.DownTo(ctx, 112)
	must(err)
	_, err = provider.Up(ctx)
	must(err)
	verify("second up")
}
