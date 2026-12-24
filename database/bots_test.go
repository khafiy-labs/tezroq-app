package database

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"crypto/sha256"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/operator"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// fakeTelegram answers the Bot API. The ID of a bot is the first part of its token.
type fakeTelegram struct {
	mu      sync.Mutex
	secrets map[string]string
	fail    map[string]int
}

func (f *fakeTelegram) RoundTrip(r *http.Request) (*http.Response, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	token, method, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/bot"), "/")
	id, _, _ := strings.Cut(token, ":")
	raw, _ := io.ReadAll(r.Body)
	status, body := 200, `{"ok":true,"result":{}}`
	switch {
	case f.fail[method] != 0:
		status, body = f.fail[method], `{"ok":false}`
	case method == "getMe":
		body = `{"ok":true,"result":{"id":` + id + `,"is_bot":true,"username":"bot_` + id + `"}}`
	case method == "setWebhook":
		var in struct {
			Secret string `json:"secret_token"`
		}
		_ = json.Unmarshal(raw, &in)
		f.secrets[id] = in.Secret
	}
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
}

// checkBots runs after checkSupport and uses its stores and sessions.
func checkBots(t *testing.T, p *pgxpool.Pool, url string) {
	const (
		tokenA = "9101:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
		tokenB = "9102:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
		root   = "bots-root"
		seller = "bots-seller"
		staff  = "bots-staff"
		staffU = "30000000-0000-4000-8000-0000000000e9"
		branch = "40000000-0000-4000-8000-0000000000e9"
	)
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
	exec("SELECT tezroq.add_platform_admin('bots-root@example.org')")
	exec("INSERT INTO tezroq.users(id,email) VALUES ($1,'bots-staff@example.org')", staffU)
	exec("INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'seller')", platOrg, platShop, staffU)
	// The Mini App opens only a store with a default warehouse.
	exec("INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Main')", platOrg, platOther, branch)
	exec("INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,name,is_default) VALUES ($1,$2,$3,'Main',true)", platOrg, platOther, branch)
	for cookie, email := range map[string]string{root: "bots-root@example.org", seller: "plat-owner@example.org", staff: "bots-staff@example.org"} {
		h := sha256.Sum256([]byte(cookie))
		if cookie == root {
			exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email',$2)", h[:], email)
			continue
		}
		exec("INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email',$2,$3,$4)", h[:], email, platOrg, platShop)
	}
	var slugA, slugB string
	if err := admin.QueryRow(ctx, "SELECT (SELECT slug FROM tezroq.stores WHERE id=$1),(SELECT slug FROM tezroq.stores WHERE id=$2)", platShop, platOther).Scan(&slugA, &slugB); err != nil {
		t.Fatal(err)
	}

	telegram := &fakeTelegram{secrets: map[string]string{}, fail: map[string]int{}}
	bots := &bot.Service{DB: p, Key: bot.NewKey(), Origin: platOrigin, Shared: 9100, Transport: telegram}
	stores := store.Handler{DB: p, Origin: platOrigin, Platform: "/platform/"}
	router := chi.NewRouter()
	service := login.Service{DB: p, Origin: platOrigin, BotBuyer: func(ctx context.Context, id, raw string, now time.Time) (login.Account, []byte, error) {
		return bots.Buyer(ctx, bot.ParseID(id), raw, now)
	}}
	service.Register(router)
	cart.Register(router, stores)
	operator.Register(router, stores, "/admin/", bots)
	bot.Register(router, stores, bots)
	router.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(p, "9100", "shared-secret", bots, nil))
	send := func(cookie, method, path, body string, header ...string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		req.Header.Set("Origin", platOrigin)
		req.Header.Set("Content-Type", "application/json")
		for i := 0; i+1 < len(header); i += 2 {
			req.Header.Set(header[i], header[i+1])
		}
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: "__Host-session", Value: cookie})
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	call := func(cookie, method, path, body string, want int, contains ...string) string {
		t.Helper()
		w := send(cookie, method, path, body)
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, want, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("%s %s: missing %s in %s", method, path, part, w.Body)
			}
		}
		if strings.Contains(w.Body.String(), "aaaaaaaa") || strings.Contains(w.Body.String(), "bbbbbbbb") {
			t.Fatalf("%s %s returned a token", method, path)
		}
		return w.Body.String()
	}
	platformA, platformB := "platform/stores/"+platShop+"/bot", "platform/stores/"+platOther+"/bot"
	edit := "stores/" + platShop + "/bot"

	// Only a platform admin connects a bot, and a bot belongs to one store.
	call(root, "GET", platformA, "", 200, `"bot":null`)
	call(root, "POST", platformA+"/sync", "", 404, "BOT_NOT_FOUND")
	call(seller, "GET", platformA, "", 404)
	call(seller, "PUT", platformA, `{"token":"`+tokenA+`"}`, 404)
	call(root, "PUT", platformA, `{"token":"9101:short"}`, 422, "BOT_TOKEN_INVALID")
	call(root, "PUT", platformA, `{"token":"9100:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}`, 409, "BOT_TAKEN", `"store":""`)
	telegram.fail["setWebhook"] = 502
	call(root, "PUT", platformA, `{"token":"`+tokenA+`"}`, 200, "BOT_UNAVAILABLE", `"pending":["webhook","menu"]`)
	delete(telegram.fail, "setWebhook")
	call(root, "POST", platformA+"/sync", "", 200, `"pending":[]`, `"sync_error":""`, `"username":"bot_9101"`, `"app_url":"`+platOrigin+`/?bot=9101"`)
	call(root, "PUT", platformB, `{"token":"`+tokenA+`"}`, 409, "BOT_TAKEN")
	call(root, "PUT", platformB, `{"token":"`+tokenB+`"}`, 200, `"pending":[]`)
	call("", "GET", "shop-bots/9101", "", 200, `{"slug":"`+slugA+`"}`)
	call("", "GET", "shop-bots/9103", "", 404)

	// Row level security hides a bot without its store or its ID.
	for setting, want := range map[string]int{"": 0, "9101": 1} {
		err := pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
			var n int
			if _, err := tx.Exec(ctx, "SELECT set_config('app.telegram_bot',$1,true)", setting); err != nil {
				return err
			}
			err := tx.QueryRow(ctx, "SELECT count(*) FROM tezroq.store_bots").Scan(&n)
			if err == nil && n != want {
				t.Errorf("bot %q sees %d rows", setting, n)
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}

	// The seller edits the texts.
	call(staff, "GET", edit, "", 200, `"username":"bot_9101"`)
	call(staff, "PATCH", edit, `{"expected_version":1,"name_uz":"Atlas"}`, 403)
	call(seller, "GET", "stores/"+platOther+"/bot", "", 404)
	call(seller, "PATCH", edit, `{"expected_version":9,"name_uz":"Atlas"}`, 409, "STALE_BOT")
	call(seller, "PATCH", edit, `{"expected_version":1,"name_uz":""}`, 422, "INVALID_BOT", "name_uz")
	telegram.fail["setMyName"] = 429
	call(seller, "PATCH", edit, `{"expected_version":1,"name_uz":"Atlas","welcome_uz":"Salom","menu_text":"Ochish"}`, 200,
		"BOT_RATE_LIMITED", `"pending":["name_uz"]`, `"version":2`)
	delete(telegram.fail, "setMyName")
	call(seller, "PATCH", edit, `{"expected_version":2}`, 200, `"pending":[]`, `"version":2`, `"sync_error":""`)

	// The webhook answers /start once.
	hook := func(id, secret, update, text string) *httptest.ResponseRecorder {
		return send("", "POST", "webhooks/telegram/"+id, `{"update_id":`+update+`,"message":{"text":"`+text+`","chat":{"id":5,"type":"private"},"from":{"id":5,"language_code":"uz"}}}`,
			"X-Telegram-Bot-Api-Secret-Token", secret)
	}
	secretA := telegram.secrets["9101"]
	for id, secret := range map[string]string{"9101": telegram.secrets["9102"], "9102": secretA, "9103": secretA, "9100": secretA} {
		if w := hook(id, secret, "1", "/start"); w.Code != 401 {
			t.Fatalf("bot %s accepted a foreign secret: %d", id, w.Code)
		}
	}
	if w := hook("9101", secretA, "1", "/start abc"); w.Code != 200 || !strings.Contains(w.Body.String(), `"text":"Salom"`) || !strings.Contains(w.Body.String(), "/?bot=9101") {
		t.Fatalf("start %d %s", w.Code, w.Body)
	}
	for update, text := range map[string]string{"1": "/start", "2": "salom"} {
		if w := hook("9101", secretA, update, text); w.Code != 200 || w.Body.Len() != 0 {
			t.Fatalf("%s %s: %d %s", update, text, w.Code, w.Body)
		}
	}

	// A session of a store bot works only in the store of that bot.
	attempt := func(token, id string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"initData": signedInitData(token, "7101"), "bot": id})
		return send("", "POST", "auth/telegram", string(body))
	}
	enter := func(token, id string) string {
		t.Helper()
		w := attempt(token, id)
		if w.Code != 204 || len(w.Result().Cookies()) != 1 {
			t.Fatalf("login through bot %s: %d", id, w.Code)
		}
		return w.Result().Cookies()[0].Value
	}
	for _, id := range []string{"", "9102", "9103", "x"} {
		if w := attempt(tokenA, id); w.Code != 401 {
			t.Fatalf("bot %q accepted the signature of another bot: %d", id, w.Code)
		}
	}
	orders := func(cookie, slug string, want int) {
		t.Helper()
		if w := send(cookie, "GET", "shop/"+slug+"/me/orders", "", "X-Telegram-User", "7101"); w.Code != want {
			t.Fatalf("orders of %s: got %d want %d: %s", slug, w.Code, want, w.Body)
		}
	}
	// A session of the shared bot works in both stores.
	common := sha256.Sum256([]byte("bots-common"))
	exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'telegram','7101')", common[:])
	orders("bots-common", slugA, 200)
	orders("bots-common", slugB, 200)
	buyer := enter(tokenA, "9101")
	orders(buyer, slugA, 200)
	orders(buyer, slugB, 401)
	w := send(buyer, "POST", "auth/refresh", "{}")
	if w.Code != 204 {
		t.Fatalf("refresh %d", w.Code)
	}
	buyer = w.Result().Cookies()[0].Value
	orders(buyer, slugA, 200)
	orders(buyer, slugB, 401)

	// A new token of the same bot keeps the texts and ends the old sessions.
	call(root, "PUT", platformA, `{"token":"9101:ccccccccccccccccccccccccccccccccccc"}`, 200, `"name_uz":"Atlas"`)
	orders(buyer, slugA, 401)
	buyer = enter("9101:ccccccccccccccccccccccccccccccccccc", "9101")
	orders(buyer, slugA, 200)
	telegram.fail["deleteWebhook"] = 502
	call(root, "DELETE", platformA, "", 200, `"bot":null`, `"cleaned":false`)
	orders(buyer, slugA, 401)
	if w := hook("9101", secretA, "3", "/start"); w.Code != 401 {
		t.Fatalf("a removed bot answered: %d", w.Code)
	}

	var audited, leaked bool
	if err := admin.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.audit_log WHERE resource='store_bots' AND action='INSERT' AND store_id=$1),
 EXISTS(SELECT FROM tezroq.audit_log WHERE diff ? 'token_cipher')`, platShop).Scan(&audited, &leaked); err != nil || !audited || leaked {
		t.Fatalf("audit %v, leaked %v: %v", audited, leaked, err)
	}
}
