package database

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/pressly/goose/v3"
)

// checkBotOwner covers B10, B12 and the bot part of A29: the owner connects
// the bot, a replacement needs a confirmation, and a test changes no live data.
func checkBotOwner(t *testing.T, dsn string) {
	const (
		org       = "10000000-0000-4000-8000-00000000b5f1"
		shop      = "20000000-0000-4000-8000-00000000b5f1"
		otherOrg  = "10000000-0000-4000-8000-00000000b5f2"
		otherShop = "20000000-0000-4000-8000-00000000b5f2"
		branch    = "d0000000-0000-4000-8000-00000000b5f1"
		warehouse = "e0000000-0000-4000-8000-00000000b5f1"
		token     = "9201:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
		renewed   = "9201:ccccccccccccccccccccccccccccccccccc"
		foreign   = "https://old.example.org/hook/very-secret"
		tester    = "8101"
		stranger  = "8102"
	)
	user := func(n int) string { return fmt.Sprintf("30000000-0000-4000-8000-00000000b5f%d", n) }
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

	exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,'Bot'),($2,'Boshqa')`, org, otherOrg)
	exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,'Bot do‘koni','bot-shop'),($3,$4,'Maxfiy nom','bot-other')`, org, shop, otherOrg, otherShop)
	exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, org, shop, branch)
	exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, org, shop, branch, warehouse)
	for i, m := range [][3]string{{"owner", org, shop}, {"admin", org, shop}, {"seller", org, shop}, {"other", otherOrg, otherShop}} {
		email, role := "bot-"+m[0]+"@example.org", m[0]
		if role == "other" {
			role = "owner"
		}
		exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,$2)`, user(i+1), email)
		exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,$4)`, m[1], m[2], user(i+1), role)
		h := sha256.Sum256([]byte("bot-" + m[0]))
		exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email',$2,$3,$4)`, h[:], email, m[1], m[2])
	}
	var product, variant string
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		w, err := catalog.Open(ctx, tx, user(1), org, shop)
		if err != nil {
			return err
		}
		category, err := w.Category(ctx, "Ko‘ylaklar", nil)
		if err != nil {
			return err
		}
		if product, err = w.Create(ctx, catalog.Product{Category: category, Name: "Atlas", Unit: "pcs", Variants: []catalog.Variant{{SKU: "BOT-M", Options: map[string]string{"size": "M"}}}}); err != nil {
			return err
		}
		if err = w.Transition(ctx, product, "published"); err != nil {
			return err
		}
		if err = tx.QueryRow(ctx, `SELECT id::text FROM tezroq.variants WHERE product_id=$1`, product).Scan(&variant); err != nil {
			return err
		}
		return inventory.Apply(ctx, tx, user(1), org, shop, "bot-receipt", inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: variant, Quantity: "2"})
	}))
	exec(`UPDATE tezroq.variants SET price_minor=24900000 WHERE id=$1`, variant)
	exec(`UPDATE tezroq.stores SET delivery_rates='{"Flat":1500000}' WHERE id=$1`, shop)
	settings := func(version int, open bool) {
		exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id)
 VALUES ($1,$2,$3,1,jsonb_build_object('storefront',jsonb_build_object('color','#126755','logo','','open',$4::bool,'require_name',true,'require_phone',true,'product_link','','description','')),$5)`, org, shop, version, open, user(1))
	}

	telegram := &fakeTelegram{secrets: map[string]string{}, fail: map[string]int{}, hooks: map[string]string{}, menus: map[string]string{}}
	calls := func(method string) (n int) {
		telegram.mu.Lock()
		defer telegram.mu.Unlock()
		for _, m := range telegram.calls {
			if method == "" || m == method {
				n++
			}
		}
		return n
	}
	hook := func() string {
		telegram.mu.Lock()
		defer telegram.mu.Unlock()
		return telegram.hooks["9201"]
	}
	setHook := func(address string) {
		telegram.mu.Lock()
		defer telegram.mu.Unlock()
		telegram.hooks["9201"] = address
	}
	build := func(bots *bot.Service) http.Handler {
		router := chi.NewRouter()
		stores := store.Handler{DB: pool, Origin: origin}
		service := login.Service{DB: pool, Origin: origin, BotBuyer: func(ctx context.Context, id, raw string, now time.Time) (login.Account, []byte, error) {
			return bots.Buyer(ctx, bot.ParseID(id), raw, now)
		}}
		service.Register(router)
		cart.Register(router, stores)
		payment.Register(router, stores, payment.Sandbox{})
		stores.Register(router)
		bot.Register(router, stores, bots)
		router.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(pool, "9200", "shared-secret", bots, nil))
		return router
	}
	key := bot.NewKey()
	enabled := build(&bot.Service{DB: pool, Key: key, Origin: origin, Shared: 9200, Transport: telegram})
	disabled := build(&bot.Service{DB: pool, Origin: origin, Shared: 9200, Transport: telegram})
	send := func(router http.Handler, cookie, method, path, body string, header ...string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		for i := 0; i+1 < len(header); i += 2 {
			r.Header.Set(header[i], header[i+1])
		}
		if cookie != "" {
			r.AddCookie(&http.Cookie{Name: "__Host-session", Value: cookie})
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	check := func(w *httptest.ResponseRecorder, want int, contains ...string) string {
		t.Helper()
		if w.Code != want {
			t.Fatalf("got %d want %d: %s", w.Code, want, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("missing %s in %s", part, w.Body)
			}
		}
		for _, secret := range []string{"aaaaaaaa", "cccccccc", "very-secret"} {
			if strings.Contains(w.Body.String(), secret) {
				t.Fatalf("the answer has a secret: %s", w.Body)
			}
		}
		return w.Body.String()
	}
	call := func(cookie, method, path, body string, want int, contains ...string) string {
		t.Helper()
		return check(send(enabled, cookie, method, path, body), want, contains...)
	}
	// state is the content of every table except the listed ones.
	state := func(without ...string) map[string]string {
		t.Helper()
		rows, err := admin.Query(ctx, `SELECT quote_ident(schemaname)||'.'||quote_ident(tablename) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1`)
		must(err)
		tables, err := pgx.CollectRows(rows, pgx.RowTo[string])
		must(err)
		out := map[string]string{}
		for _, table := range tables {
			if slices.Contains(without, strings.TrimPrefix(table, "tezroq.")) {
				continue
			}
			var hash string
			must(admin.QueryRow(ctx, `SELECT coalesce(md5(string_agg(x::text,'|' ORDER BY x::text)),'') FROM `+table+` x`).Scan(&hash))
			out[table] = hash
		}
		return out
	}
	same := func(name string, before, after map[string]string) {
		t.Helper()
		if len(before) < 40 {
			t.Fatalf("%s compares only %d tables", name, len(before))
		}
		for table, hash := range before {
			if after[table] != hash {
				t.Errorf("%s changed %s", name, table)
			}
		}
	}
	const (
		path  = "stores/" + shop + "/bot"
		body  = `{"token":"` + token + `"}`
		other = "stores/" + otherShop + "/bot"
	)
	type found struct {
		Revision string `json:"revision"`
	}
	preview := func(cookie, path, token string, contains ...string) string {
		t.Helper()
		var out found
		must(json.Unmarshal([]byte(call(cookie, "POST", path+"/preview", `{"token":"`+token+`"}`, 200, contains...)), &out))
		if out.Revision == "" {
			t.Fatal("no revision")
		}
		return out.Revision
	}
	with := func(token, revision, more string) string {
		return `{"token":"` + token + `","revision":"` + revision + `"` + more + `}`
	}

	// A29: a service without its settings hides the action and calls nobody.
	check(send(disabled, "bot-owner", "GET", path, ""), 200, `"bot":null`, `"enabled":false`)
	for _, x := range [][3]string{{"POST", path + "/preview", body}, {"PUT", path, body}, {"POST", path + "/test", ""}} {
		check(send(disabled, "bot-owner", x[0], x[1], x[2]), 503, "BOTS_DISABLED")
	}

	// Only the owner of this store reaches Telegram.
	for cookie, want := range map[string]int{"bot-admin": 403, "bot-seller": 403, "bot-other": 404, "": 401} {
		for _, x := range [][3]string{{"POST", path + "/preview", body}, {"PUT", path, body}, {"DELETE", path, ""}, {"POST", path + "/test", ""}, {"GET", path + "/test", ""}, {"DELETE", path + "/test", ""}} {
			if w := send(enabled, cookie, x[0], x[1], x[2]); w.Code != want {
				t.Fatalf("%q %s %s: got %d want %d", cookie, x[0], x[1], w.Code, want)
			}
		}
	}
	check(send(enabled, "bot-owner", "PUT", path, body, "Origin", "https://evil.example"), 403)
	if n := calls(""); n != 0 {
		t.Fatalf("%d calls to Telegram without a right", n)
	}

	// A guided opening must confirm the current preview even for a fresh bot.
	exec(`INSERT INTO tezroq.store_setups(organization_id,store_id,answers) VALUES ($1,$2,'{}')`, org, shop)
	call("bot-owner", "PUT", path, body, 409, "BOT_IN_USE")
	if calls("setWebhook")+calls("setMyName")+calls("setChatMenuButton") != 0 {
		t.Fatal("unconfirmed opening changed the bot")
	}
	exec(`DELETE FROM tezroq.store_setups WHERE organization_id=$1 AND store_id=$2`, org, shop)

	// B10: the webhook of another service stays until the owner confirms it.
	setHook(foreign)
	var thumb bytes.Buffer
	must(jpeg.Encode(&thumb, image.NewRGBA(image.Rect(0, 0, 16, 16)), nil))
	telegram.thumbnail = thumb.Bytes()
	profile := `{"total_count":1,"photos":[[{"file_id":"photo","file_unique_id":"stable","width":16,"height":16}]]}`
	telegram.profile = map[string]string{"getMyName": `{"name":"Eski bot"}`, "getUserProfilePhotos": profile, "getFile": `{"file_path":"photos/p.jpg"}`}
	revision := preview("bot-owner", path, token, `"foreign_webhook":true`, `"webhook_host":"old.example.org"`, `"in_use":true`, `"connected":false`, "Eski bot", "data:image/jpeg;base64,")
	call("bot-owner", "PUT", path, body, 409, "BOT_IN_USE")
	call("bot-owner", "PUT", path, `{"token":"`+token+`","confirm":true}`, 400)
	telegram.profile["getMyName"] = `{"name":"Boshqa nom"}`
	call("bot-owner", "PUT", path, with(token, revision, ""), 409, "BOT_IN_USE")
	if hook() != foreign || calls("setWebhook")+calls("setMyName")+calls("setChatMenuButton") != 0 {
		t.Fatal("an unconfirmed connection changed the bot")
	}
	call("bot-owner", "GET", path, "", 200, `"bot":null`, `"enabled":true`)
	revision = preview("bot-owner", path, token)
	telegram.fail["setWebhook"] = 429
	call("bot-owner", "PUT", path, with(token, revision, ""), 200, `"username":"bot_9201"`, `"pending":["webhook"]`, "BOT_RATE_LIMITED")
	delete(telegram.fail, "setWebhook")
	call("bot-owner", "POST", path+"/test", "", 409, "BOT_NOT_READY")
	// A later delivery does not repeat the confirmation by itself.
	call("bot-owner", "PATCH", path, `{"expected_version":1}`, 200, `"pending":["webhook"]`, `"sync_error":"BOT_REJECTED"`, `"foreign_webhook":true`)
	call("bot-admin", "PATCH", path, `{"expected_version":1,"apply":["webhook"]}`, 403)
	if hook() != foreign {
		t.Fatal("a delivery replaced a foreign webhook")
	}
	call("bot-owner", "PATCH", path, `{"expected_version":1,"apply":["webhook"]}`, 200, `"pending":[]`, `"sync_error":""`, `"foreign_webhook":false`)
	ours := origin + "/api/v1/webhooks/telegram/9201"
	if hook() != ours {
		t.Fatalf("webhook %q", hook())
	}

	// Another owner learns only that the bot is busy.
	downloads := calls("downloadPhoto")
	for _, x := range [][2]string{{"POST", other + "/preview"}, {"PUT", other}} {
		if got := call("bot-other", x[0], x[1], body, 409, "BOT_TAKEN", `"store":""`); strings.Contains(got, "do‘koni") {
			t.Fatal("the name of another store leaked")
		}
	}

	if calls("downloadPhoto") != downloads {
		t.Fatal("a taken bot's photo was requested")
	}
	delete(telegram.profile, "getUserProfilePhotos")
	delete(telegram.profile, "getFile")

	// The same rule holds for a new token of the connected bot.
	setHook(foreign)
	call("bot-owner", "PUT", path, `{"token":"`+renewed+`"}`, 409, "BOT_IN_USE")
	revision = preview("bot-owner", path, renewed, `"connected":true`, `"foreign_webhook":true`)
	call("bot-owner", "PUT", path, with(renewed, revision, ""), 200, `"pending":[]`)
	if hook() != ours {
		t.Fatal("a confirmed token did not take the webhook")
	}

	buyer := func(token, id string) func(method, path, key, body string) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(map[string]string{"initData": signedInitData(token, id), "bot": "9201"})
		w := send(enabled, "", "POST", "auth/telegram", string(raw))
		if w.Code != 204 || len(w.Result().Cookies()) != 1 {
			t.Fatalf("Mini App login %d", w.Code)
		}
		cookie := w.Result().Cookies()[0].Value
		return func(method, path, key, body string) *httptest.ResponseRecorder {
			return send(enabled, cookie, method, "shop/bot-shop/"+path, body, "Idempotency-Key", key, "X-Telegram-User", id)
		}
	}
	update := 0
	start := func(secret, from, text string) *httptest.ResponseRecorder {
		update++
		return send(enabled, "", "POST", "webhooks/telegram/9201", `{"update_id":`+strconv.Itoa(update)+`,"message":{"text":"`+text+`","chat":{"id":`+from+`,"type":"private"},"from":{"id":`+from+`,"language_code":"uz","first_name":"Ali","last_name":"Valiyev"}}}`,
			"X-Telegram-Bot-Api-Secret-Token", secret)
	}
	order := func(quantity, revision string) string {
		return `{"lines":[{"variant_id":"` + variant + `","quantity":"` + quantity + `"}],"name":"Ali","phone":"901112233","save":true,"delivery":{"address":"Chilonzor 9","zone":""}` + options(shop, "cash", "delivery") + `,"pricing_revision":"` + revision + `"}`
	}
	price := func(w *httptest.ResponseRecorder, contains ...string) string {
		t.Helper()
		var out struct {
			Revision string `json:"pricing_revision"`
		}
		must(json.Unmarshal([]byte(check(w, 200, contains...)), &out))
		return out.Revision
	}

	// B12: only the account that opens the link becomes a tester.
	settings(1, false)
	secret := telegram.secrets["9201"]
	link := func() string {
		t.Helper()
		answer := call("bot-owner", "POST", path+"/test", "", 200, `"expires_at"`)
		code := regexp.MustCompile(`https://t\.me/bot_9201\?start=(test_[A-Z0-9]{20,})"`).FindStringSubmatch(answer)
		if code == nil {
			t.Fatal("no test link", answer)
		}
		return code[1]
	}
	code := link()
	check(start(secret, stranger, "/start test_WRONG"), 200, "muddati o‘tgan")
	if w := start("wrong", stranger, "/start "+code); w.Code != 401 {
		t.Fatalf("wrong secret: %d", w.Code)
	}
	check(start(secret, tester, "/start "+code), 200, "Sinov rejimi", "/?bot=9201")
	check(start(secret, stranger, "/start "+code), 200, "muddati o‘tgan")
	code = link()
	exec(`UPDATE tezroq.bot_test_links SET expires_at=now()-interval '1 second' WHERE store_id=$1`, shop)
	check(start(secret, stranger, "/start "+code), 200, "muddati o‘tgan")
	call("bot-owner", "GET", path+"/test", "", 200, `"testers":[{"name":"Ali Valiyev"`, `"orders":[]`)

	trial, live := buyer(renewed, tester), buyer(renewed, stranger)
	check(live("POST", "checkout/preview", "", order("1", "")), 409, "STORE_CLOSED")
	check(live("POST", "checkout/test", "t", order("1", "")), 409, "TEST_ENDED")
	quote := price(trial("POST", "checkout/preview", "", order("1", "")), `"test":true`, `"total_minor":"26400000"`)
	check(trial("GET", "me/test-mode", "", ""), 200, `"test":true`)
	check(live("GET", "me/test-mode", "", ""), 200, `"test":false`)
	before := state("bot_test_orders")
	check(trial("GET", "me/profile", "", ""), 200, `"saved":false`, `"phone":""`, `"can_request_contact":false`)
	check(trial("POST", "me/contact", "", "{}"), 409, "TEST_MODE")
	check(trial("DELETE", "me/profile", "", ""), 409, "TEST_MODE")
	check(trial("POST", "checkout", "t", order("1", quote)), 409, "TEST_MODE")
	check(trial("POST", "checkout/test", "", order("1", quote)), 422)
	check(trial("POST", "checkout/test", "t", order("1", "old")), 409, "PRICE_CHANGED")
	check(trial("POST", "checkout/test", "t", order("3", quote)), 409)
	for range 2 {
		check(trial("POST", "checkout/test", "t", order("1", quote)), 200, `"test":true`, `"total_minor":"26400000"`, `"delivery":true`)
	}
	check(trial("GET", "me/orders", "", ""), 200, `"items":[]`)
	same("a test", before, state("bot_test_orders"))
	var tests int
	must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.bot_test_orders WHERE store_id=$1`, shop).Scan(&tests))
	if tests != 1 {
		t.Fatalf("%d results of one test", tests)
	}
	call("bot-owner", "GET", path+"/test", "", 200, `"total_minor":"26400000"`)
	var testID string
	must(admin.QueryRow(ctx, `SELECT id::text FROM tezroq.bot_test_orders WHERE store_id=$1`, shop).Scan(&testID))
	progress := path + "/test/orders/" + testID
	call("bot-other", "POST", progress, `{"expected_status":"pending","status":"confirmed"}`, 404)
	call("bot-owner", "POST", path+"/test/orders/00000000-0000-4000-8000-000000000001", `{"expected_status":"pending","status":"confirmed"}`, 404)
	call("bot-owner", "POST", progress, `{"expected_status":"pending","status":"completed"}`, 400)
	for _, step := range [][2]string{{"pending", "confirmed"}, {"confirmed", "processing"}, {"processing", "ready"}, {"ready", "completed"}} {
		body := fmt.Sprintf(`{"expected_status":%q,"status":%q}`, step[0], step[1])
		call("bot-owner", "POST", progress, body, 200, `"status":"`+step[1]+`"`)
		call("bot-owner", "POST", progress, body, 200, `"status":"`+step[1]+`"`)
	}
	call("bot-owner", "POST", progress, `{"expected_status":"pending","status":"confirmed"}`, 409, "STALE_STATE")
	same("practice status transitions", before, state("bot_test_orders"))

	exec(`UPDATE tezroq.stores SET suspended_at=now(),suspended_reason='test' WHERE id=$1`, shop)
	check(trial("POST", "checkout/preview", "", order("1", "")), 409, "STORE_CLOSED")
	exec(`UPDATE tezroq.stores SET suspended_at=NULL,suspended_reason=NULL WHERE id=$1`, shop)

	// The same account is a normal buyer after the test, and its order is real.
	call("bot-owner", "DELETE", path+"/test", "", 200, `"testers":[]`)
	check(trial("GET", "me/test-mode", "", ""), 200, `"test":false`)
	check(trial("POST", "checkout/preview", "", order("1", "")), 409, "STORE_CLOSED")
	settings(2, true)
	quote = price(trial("POST", "checkout/preview", "", order("1", "")), `"test":false`)
	check(trial("POST", "checkout/test", "t", order("1", quote)), 409, "TEST_ENDED")
	check(trial("POST", "checkout", "t", order("1", quote)), 201)
	var orders, held int
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.orders WHERE store_id=$1),(SELECT count(*) FROM tezroq.reservations WHERE store_id=$1)`, shop).Scan(&orders, &held))
	if orders != 1 || held != 1 {
		t.Fatalf("%d orders and %d reservations after one real checkout", orders, held)
	}

	// B10: a disconnected bot leaves the store as it is.
	check(start(secret, tester, "/start "+link()), 200, "Sinov rejimi")
	code = link()
	skip := []string{"store_bots", "bot_test_links", "bot_testers", "bot_test_orders", "audit_log", "sessions"}
	before = state(skip...)
	call("bot-owner", "DELETE", path, "", 200, `"bot":null`, `"cleaned":true`, `"enabled":true`)
	same("a disconnection", before, state(skip...))
	if hook() != "" {
		t.Fatal("the webhook stays after a disconnection")
	}
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.bot_testers)+(SELECT count(*) FROM tezroq.bot_test_links)+(SELECT count(*) FROM tezroq.bot_test_orders)`).Scan(&tests))
	if tests != 0 {
		t.Fatal("the test survived the connection")
	}
	call("bot-owner", "GET", "store", "", 200, "bot-shop")
	check(trial("GET", "me/orders", "", ""), 401)
	if w := start(secret, tester, "/start "+code); w.Code != 401 || w.Body.Len() != 0 {
		t.Fatalf("a late update: %d %s", w.Code, w.Body)
	}
	call("bot-owner", "DELETE", path, "", 200, `"cleaned":true`)

	// The bot moves to another store. A late update and an old session stay out.
	telegram.profile = nil
	revision = preview("bot-other", other, renewed, `"connected":false`, `"foreign_webhook":false`)
	call("bot-other", "PUT", other, with(renewed, revision, `,"texts":true`), 200, `"pending":[]`)
	if w := start(secret, tester, "/start"); w.Code != 401 {
		t.Fatalf("a late update after a move: %d", w.Code)
	}
	check(trial("GET", "me/orders", "", ""), 401)
	call("bot-owner", "PUT", path, `{"token":"`+renewed+`"}`, 409, "BOT_TAKEN")

	// A disconnection keeps the webhook of the service that took the bot.
	setHook(foreign)
	removed := calls("deleteWebhook")
	call("bot-other", "DELETE", other, "", 200, `"cleaned":true`)
	if hook() != foreign || calls("deleteWebhook") != removed {
		t.Fatal("a disconnection removed a foreign webhook")
	}
	setHook("")

	// The first store connects the bot again and works as before.
	revision = preview("bot-owner", path, renewed)
	call("bot-owner", "PUT", path, with(renewed, revision, ""), 200, `"pending":[]`)
	check(start(telegram.secrets["9201"], tester, "/start"), 200, "/?bot=9201")
	// Mini App data works once, and its time has whole seconds.
	time.Sleep(1100 * time.Millisecond)
	check(buyer(renewed, tester)("GET", "me/orders", "", ""), 200, `"status":"pending"`)

	// D20: a connected existing bot, isolated fake transport and real signed
	// Mini App login. This sale uses v2.2 pickup, not the legacy delivery order.
	// No provider or real Telegram network is invoked.
	exec(`INSERT INTO tezroq.sales_policies(organization_id,store_id,version,terms,actor_id,activated_at) VALUES($1,$2,1,
 '{"path":"direct","consultation":false,"pickup":true,"delivery":false,"payments":[{"method":"cash","timing":"receipt","fulfillments":["pickup"]}],"deadlines":{"cash_hold_minutes":1440,"transfer_minutes":15,"receipt_review_minutes":1440,"quote_minutes":4320,"individual_payment_minutes":1440,"pickup_minutes":2880}}',$3,now())`, org, shop, user(1))
	exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id) VALUES($1,$2,3,1,'{"storefront":{"color":"#126755","logo":"","open":true,"require_name":true,"require_phone":true,"product_link":"","pickup_address":"Markaz 1","pickup_hours":"09:00–18:00"}}',$3)`, org, shop, user(1))
	exec(`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id) VALUES($1,$2,1,'live',$3)`, org, shop, user(1))
	check(start(telegram.secrets["9201"], "8103", "/start"), 200, "/?bot=9201")
	full := buyer(renewed, "8103")
	pickupBody := func(rev string) string {
		return `{"lines":[{"variant_id":"` + variant + `","quantity":"1"}],"name":"Sinov xaridor","phone":"901112234"` + options(shop, "cash", "pickup") + `,"pricing_revision":"` + rev + `"}`
	}
	snapshot := func() string {
		var data string
		must(admin.QueryRow(ctx, `SELECT concat_ws('/',on_hand,reserved,(SELECT count(*) FROM tezroq.orders WHERE store_id=$1),(SELECT count(*) FROM tezroq.reservations WHERE store_id=$1)) FROM tezroq.stock_balances WHERE store_id=$1 AND variant_id=$2 AND warehouse_id=$3`, shop, variant, warehouse).Scan(&data))
		return data
	}
	stockBefore := snapshot()
	fullRev := price(full("POST", "checkout/preview", "", pickupBody("")), `"total_minor":"24900000"`)
	if snapshot() != stockBefore {
		t.Fatal("D20 preview reserved stock")
	}
	var placed map[string]string
	must(json.Unmarshal([]byte(check(full("POST", "checkout", "d20-order", pickupBody(fullRev)), 201)), &placed))
	id := placed["order_id"]
	if id == "" {
		t.Fatal("D20 no order ID")
	}
	check(full("POST", "checkout", "d20-order", pickupBody(fullRev)), 200, id)
	op := "stores/" + shop + "/orders/" + id
	move := func(version int, status string, want int) {
		body := fmt.Sprintf(`{"expected_version":%d,"status":%q,"reason":"D20 isolated sale"}`, version, status)
		key := "d20-" + status
		check(send(enabled, "bot-owner", "POST", op+"/transitions", body, "Idempotency-Key", key), want)
		if want == 200 {
			check(send(enabled, "bot-owner", "POST", op+"/transitions", body, "Idempotency-Key", key), 200)
		}
	}
	move(1, "confirmed", 200)
	move(2, "ready", 200)
	move(3, "completed", 409)
	move(3, "handed_over", 200)
	check(full("GET", "me/orders/"+id, "", ""), 200, `"status":"ready"`, `"handed_at":`, `"paid_minor":"0"`)
	move(4, "completed", 409)
	cash := `{"amount_minor":"24900000","currency":"UZS","method":"cash","reference":"d20-cash","confirmed":true}`
	for range 2 {
		check(send(enabled, "bot-owner", "POST", op+"/payments", cash, "Idempotency-Key", "d20-cash"), 201)
	}
	move(4, "completed", 200)
	check(full("GET", "me/orders/"+id, "", ""), 200, `"status":"completed"`, `"paid_minor":"24900000"`, `"due_minor":"0"`)
	var once bool
	must(admin.QueryRow(ctx, `SELECT o.status='completed' AND r.status='consumed'
 AND (SELECT count(*) FROM tezroq.reservations WHERE id=o.reservation_id)=1
 AND (SELECT count(*) FROM tezroq.payments WHERE order_id=o.id)=1
 AND (SELECT count(*) FROM tezroq.journal_entries WHERE order_id=o.id AND kind='handover')=1
 AND (SELECT count(*) FROM tezroq.journal_entries WHERE order_id=o.id AND kind='receipt')=1
 AND (SELECT count(*) FROM tezroq.stock_movements m JOIN tezroq.reservation_items i ON (i.organization_id,i.store_id)=(m.organization_id,m.store_id) AND m.request_key='order/'||i.movement_id::text WHERE i.reservation_id=r.id AND m.kind='handover' AND m.hand_delta=-1)=1
 FROM tezroq.orders o JOIN tezroq.reservations r ON r.id=o.reservation_id WHERE o.id=$1`, id).Scan(&once))
	if !once {
		t.Fatal("D20 sale did not have exactly one reservation, handover and receipt")
	}
	t.Log("D20: existing fake bot + signed buyer auth; 249000 UZS; one reservation, one receipt, one physical handover; repeated requests and unpaid completion verified")

	var audited, leaked bool
	must(admin.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.audit_log WHERE resource='bot_test_links' AND action='INSERT' AND store_id=$1 AND actor_id=$2),
 EXISTS(SELECT FROM tezroq.audit_log WHERE diff ? 'digest' OR diff ? 'token_cipher')`, shop, user(1)).Scan(&audited, &leaked))
	if !audited || leaked {
		t.Fatalf("audit %v, leaked %v", audited, leaked)
	}
}

// The previous release runs on the schema after a rollback, and the migration
// applies again after it.
func TestBotTestsRollback(t *testing.T) {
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
	name := fmt.Sprintf("bot_tests_%d", time.Now().UnixNano())
	must(execOK(admin.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate")))
	defer func() { _, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)") }()
	u, err := url.Parse(dsn)
	must(err)
	u.Path, u.User = "/"+name, url.User(Migrator)
	pool, err := Open(ctx, u.String(), Migrator, "1", 2*time.Second)
	must(err)
	defer pool.Close()
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	files, err := fs.Sub(migrations, "migrations")
	must(err)
	p, err := goose.NewProvider(goose.DialectPostgres, db, files)
	must(err)
	state := func(want int) {
		t.Helper()
		var n int
		must(pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM pg_tables WHERE schemaname='tezroq' AND tablename IN ('bot_test_links','bot_testers','bot_test_orders'))
 +(SELECT count(*) FROM pg_proc WHERE proname='bot_holder')
 +(SELECT count(*) FROM tezroq.role_permissions WHERE permission='store.bot_manage')`).Scan(&n))
		if n != want {
			t.Fatalf("%d of %d objects", n, want)
		}
	}
	must(Migrate(ctx, pool))
	state(5)
	_, err = p.DownTo(ctx, 74)
	must(err)
	state(0)
	must(Migrate(ctx, pool))
	state(5)
}
