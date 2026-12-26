package database

import (
	"bytes"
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
	// hooks and menus hold the addresses by the ID of the bot.
	hooks, menus map[string]string
	fail         map[string]int
	// profile holds the answer of a getter by method and language.
	profile       map[string]string
	calls         []string
	manager       string
	managedNames  map[string]string
	managedTokens map[int64]string
	thumbnail     []byte
	// pages holds the public t.me page by username.
	pages map[string]string
}

func (f *fakeTelegram) RoundTrip(r *http.Request) (*http.Response, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if strings.HasPrefix(r.URL.Path, "/file/bot") && strings.HasSuffix(r.URL.Path, "/photos/p.jpg") {
		f.calls = append(f.calls, "downloadPhoto")
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(f.thumbnail))}, nil
	}
	if r.URL.Host == "t.me" {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(f.pages[strings.TrimPrefix(r.URL.Path, "/")]))}, nil
	}
	token, method, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/bot"), "/")
	id, _, _ := strings.Cut(token, ":")
	raw, _ := io.ReadAll(r.Body)
	status, body := 200, `{"ok":true,"result":{}}`
	f.calls = append(f.calls, method)
	var in struct {
		Language string `json:"language_code"`
		UserID   int64  `json:"user_id"`
		URL      string `json:"url"`
		Secret   string `json:"secret_token"`
		Menu     struct {
			Text string `json:"text"`
			App  struct {
				URL string `json:"url"`
			} `json:"web_app"`
		} `json:"menu_button"`
	}
	_ = json.Unmarshal(raw, &in)
	if f.hooks == nil {
		f.hooks, f.menus = map[string]string{}, map[string]string{}
	}
	if answer := f.profile[method+in.Language]; answer != "" {
		body = `{"ok":true,"result":` + answer + `}`
	}
	switch {
	case f.fail[method] != 0:
		status, body = f.fail[method], `{"ok":false}`
	case method == "getMe":
		name := "bot_" + id
		if f.managedNames[id] != "" {
			name = f.managedNames[id]
		}
		body = `{"ok":true,"result":{"id":` + id + `,"is_bot":true,"username":"` + name + `"`
		if id == f.manager {
			body += `,"can_manage_bots":true`
		}
		body += `}}`
	case method == "getManagedBotToken":
		if id != f.manager || f.managedTokens[in.UserID] == "" {
			status, body = 400, `{"ok":false}`
		} else {
			encoded, _ := json.Marshal(f.managedTokens[in.UserID])
			body = `{"ok":true,"result":` + string(encoded) + `}`
		}
	case method == "getWebhookInfo":
		body = `{"ok":true,"result":{"url":"` + f.hooks[id] + `"}}`
	case method == "setWebhook":
		f.secrets[id], f.hooks[id] = in.Secret, in.URL
	case method == "deleteWebhook":
		delete(f.hooks, id)
	case method == "getChatMenuButton" && f.menus[id] != "":
		body = `{"ok":true,"result":` + f.menus[id] + `}`
	case method == "setChatMenuButton":
		delete(f.menus, id)
		if in.Menu.App.URL != "" {
			text, _ := json.Marshal(in.Menu.Text)
			f.menus[id] = `{"text":` + string(text) + `,"web_app":{"url":"` + in.Menu.App.URL + `"}}`
		}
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
	stores.Register(router)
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

	// D02: an owner enters the store of another owner as a seller. The own
	// store stays, and the owner role does not reach the other store.
	const (
		guest     = "bots-guest"
		guestOrg  = "10000000-0000-4000-8000-0000000000e9"
		guestShop = "20000000-0000-4000-8000-0000000000e9"
		guestUser = "30000000-0000-4000-8000-0000000000ea"
	)
	exec("INSERT INTO tezroq.users(id,email) VALUES ($1,'bots-guest@example.org')", guestUser)
	exec("INSERT INTO tezroq.organizations(id,name) VALUES ($1,'Guest')", guestOrg)
	exec("INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,'Guest','bots-guest')", guestOrg, guestShop)
	exec("INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')", guestOrg, guestShop, guestUser)
	guestHash := sha256.Sum256([]byte(guest))
	exec("INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email','bots-guest@example.org',$2,$3)", guestHash[:], guestOrg, guestShop)
	home := `{"organization_id":"` + guestOrg + `","store_id":"` + guestShop + `"}`
	work := `{"organization_id":"` + platOrg + `","store_id":"` + platShop + `"}`
	call(guest, "POST", "session/store", work, 404, "STORE_NOT_FOUND")
	var invited struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal([]byte(call(seller, "POST", "staff/invitations", `{"email":"bots-guest@example.org","role":"seller","branch_ids":["`+platBranch+`"]}`, 200)), &invited); err != nil || invited.Token == "" {
		t.Fatal("no invitation", err)
	}
	call(guest, "POST", "invitations/accept", `{"token":"`+invited.Token+`"}`, 200, `"role":"seller"`)
	var both struct {
		Stores []store.Summary `json:"stores"`
	}
	if err := json.Unmarshal([]byte(call(guest, "GET", "stores", "", 200)), &both); err != nil || len(both.Stores) != 2 {
		t.Fatalf("stores of the guest %+v: %v", both.Stores, err)
	}
	for _, x := range both.Stores {
		if own := x.StoreID == guestShop; own && x.Role != "owner" || !own && (x.StoreID != platShop || x.Role != "seller" || !x.Active) {
			t.Fatalf("store of the guest %+v", x)
		}
	}
	call(guest, "GET", "branches", "", 200, platBranch)
	call(guest, "GET", "staff", "", 403, "FORBIDDEN")
	call(guest, "PATCH", "store", `{"name":"Mine"}`, 403, "FORBIDDEN")
	call(guest, "PATCH", edit, `{"expected_version":2,"name_uz":"Mine"}`, 403)
	for _, shop := range []string{platShop, guestShop} {
		call(guest, "PUT", "platform/stores/"+shop+"/bot", `{"token":"`+tokenA+`"}`, 404)
		call(guest, "DELETE", "platform/stores/"+shop+"/bot", "", 404)
	}
	call(root, "PUT", "platform/stores/"+guestShop+"/bot", `{"token":"`+tokenA+`"}`, 409, "BOT_TAKEN")
	call(guest, "GET", "stores/"+guestShop+"/bot", "", 404)
	call(guest, "POST", "session/store", home, 200, guestShop)
	call(guest, "GET", "staff", "", 200, guestUser)
	call(guest, "GET", edit, "", 404)
	call(seller, "DELETE", "staff/"+guestUser, "", 200, "removed")
	call(guest, "POST", "session/store", work, 404, "STORE_NOT_FOUND")
	call(guest, "GET", "store", "", 200, guestShop)
	call(seller, "GET", edit, "", 200, `"username":"bot_9101"`, `"name_uz":"Atlas"`)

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

	checkBotDefaults(t, call, exec, telegram, router, platformA, edit)

	var audited, leaked bool
	if err := admin.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.audit_log WHERE resource='store_bots' AND action='INSERT' AND store_id=$1),
 EXISTS(SELECT FROM tezroq.audit_log WHERE diff ? 'token_cipher')`, platShop).Scan(&audited, &leaked); err != nil || !audited || leaked {
		t.Fatalf("audit %v, leaked %v: %v", audited, leaked, err)
	}
}

func checkBotDefaults(t *testing.T, call func(cookie, method, path, body string, want int, contains ...string) string, exec func(string, ...any), telegram *fakeTelegram, router http.Handler, platform, edit string) {
	const token = `{"token":"9104:ddddddddddddddddddddddddddddddddddd"`
	const root, seller, staff = "bots-root", "bots-seller", "bots-staff"
	delete(telegram.fail, "deleteWebhook")
	count := func(method string) (n int) {
		telegram.mu.Lock()
		defer telegram.mu.Unlock()
		for _, m := range telegram.calls {
			if m == method {
				n++
			}
		}
		return n
	}
	name := "Chorsu savdo"
	exec("UPDATE tezroq.stores SET name=$2 WHERE id=$1", platShop, name)

	// A preview writes nothing, and only a platform admin gets it.
	writes := count("setWebhook")
	call(seller, "POST", platform+"/preview", token+`}`, 404)
	call(root, "POST", "platform/stores/00000000-0000-4000-8000-0000000000ff/bot/preview", token+`}`, 404)
	call(root, "POST", platform+"/preview", `{"token":"9102:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}`, 409, "BOT_TAKEN")
	call(root, "POST", platform+"/preview", token+`}`, 200, `"in_use":false`, `"connected":false`, `"username":"bot_9104"`,
		`"name_uz":"`+name+`"`, name+` — onlayn do‘kon.`, `"photo":"initials"`)
	call(root, "GET", platform, "", 200, `"bot":null`)
	if count("setWebhook") != writes {
		t.Fatal("a preview changed the bot")
	}

	// A bot in use keeps its settings without a confirmation.
	telegram.hooks["9104"] = "https://old.example.org/hook"
	telegram.profile = map[string]string{"getMyName": `{"name":"Eski bot"}`,
		"getMyDescription": `{"description":"Eski tavsif"}`, "getUserProfilePhotos": `{"total_count":1}`}
	call(root, "POST", platform+"/preview", token+`}`, 200, `"in_use":true`, `"has_webhook":true`, `"has_photo":true`, "Eski tavsif")
	call(root, "PUT", platform, token+`,"texts":true,"photo":true}`, 409, "BOT_IN_USE")
	if count("setWebhook") != writes {
		t.Fatal("a refused connection changed the bot")
	}
	call(root, "PUT", platform, token+`,"confirm":true}`, 200, `"name_uz":"Eski bot"`, `"description_uz":"Eski tavsif"`, `"default_fields":["menu_text"]`, `"pending":[]`)
	if count("setMyProfilePhoto") != 0 {
		t.Fatal("the old photo is lost")
	}
	call(root, "DELETE", platform, "", 200, `"cleaned":true`)

	// The store data fills a new bot. One failed item stays and goes again alone.
	telegram.profile = nil
	telegram.fail["setMyProfilePhoto"] = 429
	call(root, "PUT", platform, token+`,"texts":true,"photo":true}`, 200, `"name_uz":"`+name+`"`, `"pending":["photo"]`, "BOT_RATE_LIMITED",
		`"default_fields":["name_uz","name_ru","short_uz","short_ru","description_uz","description_ru","menu_text","photo"]`, `"welcome_uz":""`)
	delete(telegram.fail, "setMyProfilePhoto")
	names := count("setMyName")
	call(seller, "PATCH", edit, `{"expected_version":1}`, 200, `"pending":[]`, `"version":1`)
	if count("setMyName") != names || count("setMyProfilePhoto") != 2 {
		t.Fatal("a retry sent more than the failed item")
	}

	// A custom value survives a change of the store, and only a reset removes it.
	call(seller, "PATCH", edit, `{"expected_version":1,"short_uz":"Meniki"}`, 200, `"version":2`,
		`"default_fields":["name_uz","name_ru","short_ru","description_uz","description_ru","menu_text","photo"]`)
	exec("UPDATE tezroq.stores SET name='Yangi nom' WHERE id=$1", platShop)
	call(staff, "GET", edit, "", 200, `"name_uz":"`+name+`"`, `"short_uz":"Meniki"`, `"name_uz":"Yangi nom"`)
	call(seller, "PATCH", edit, `{"expected_version":2,"name_uz":"Yangi nom","short_uz":"Yangi nom — onlayn do‘kon. Mahsulotlarni ko‘ring va buyurtma bering."}`, 200,
		`"version":3`, `"menu_text","photo","name_uz","short_uz"]`)
	if count("setMyProfilePhoto") != 3 {
		t.Fatal("the avatar kept the old initials")
	}
	call(seller, "PATCH", edit, `{"expected_version":2,"default_photo":true}`, 409, "STALE_BOT")
	call(seller, "PATCH", edit, `{"expected_version":3,"default_photo":true}`, 200, `"version":4`, `"pending":[]`)

	// The comparison shows a change from BotFather. Only the named items go again.
	telegram.profile = map[string]string{"getMyName": `{"name":"BotFather nomi"}`}
	call(staff, "GET", edit+"/telegram", "", 403)
	call(seller, "GET", "stores/"+platOther+"/bot/telegram", "", 404)
	call(seller, "GET", edit+"/telegram", "", 200, `"BotFather nomi"`, `"differs":["name_uz"`)
	call(seller, "PATCH", edit, `{"expected_version":4,"apply":["photo_media"]}`, 422, "INVALID_BOT", "apply")
	names = count("setMyName")
	call(seller, "PATCH", edit, `{"expected_version":4,"apply":["name_uz"]}`, 200, `"version":4`, `"pending":[]`)
	if count("setMyName") != names+1 {
		t.Fatal("the name did not go again")
	}

	// Two edits of one version: one wins and the other sees the conflict.
	codes := make(chan int, 2)
	for _, text := range []string{"Bir", "Ikki"} {
		go func() {
			req := httptest.NewRequest("PATCH", "/api/v1/"+edit, strings.NewReader(`{"expected_version":4,"short_uz":"`+text+`"}`))
			req.Header.Set("Origin", platOrigin)
			req.Header.Set("Content-Type", "application/json")
			req.AddCookie(&http.Cookie{Name: "__Host-session", Value: seller})
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			codes <- w.Code
		}()
	}
	if a, b := <-codes, <-codes; a+b != 200+409 {
		t.Fatalf("parallel edits: %d %d", a, b)
	}
	telegram.fail["getMyName"] = 401
	call(seller, "GET", edit+"/telegram", "", 409, "BOT_TOKEN_REVOKED")
	delete(telegram.fail, "getMyName")
	call(root, "DELETE", platform, "", 200)
	call(seller, "GET", edit+"/telegram", "", 404, "BOT_NOT_FOUND")
}
