package database

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

func checkManagedBot(t *testing.T, dsn string) {
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	db, err := pgx.Connect(ctx, dsn)
	must(err)
	defer db.Close(ctx)
	exec := func(q string, args ...any) { t.Helper(); must(execOK(db.Exec(ctx, q, args...))) }
	const org, shop, owner = "10000000-0000-4000-8000-00000000a166", "20000000-0000-4000-8000-00000000a166", "30000000-0000-4000-8000-00000000a166"
	const orgB, shopB, ownerB = "10000000-0000-4000-8000-00000000b166", "20000000-0000-4000-8000-00000000b166", "30000000-0000-4000-8000-00000000b166"
	const staff = "30000000-0000-4000-8000-00000000c166"
	for i, row := range [][3]string{{org, shop, owner}, {orgB, shopB, ownerB}} {
		name := fmt.Sprintf("managed-fixture-%d", i)
		exec(`INSERT INTO tezroq.organizations(id,name) VALUES($1,$2)`, row[0], name)
		exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES($1,$2,$3,$3)`, row[0], row[1], name)
		exec(`INSERT INTO tezroq.users(id,email) VALUES($1,$2)`, row[2], name+"@example.org")
		exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES($1,$2,$3,'owner')`, row[0], row[1], row[2])
		h := sha256.Sum256([]byte(name))
		exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email',$2,$3,$4)`, h[:], name+"@example.org", row[0], row[1])
	}
	exec(`INSERT INTO tezroq.users(id,email) VALUES($1,'managed-staff@example.org')`, staff)
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES($1,$2,$3,'seller')`, org, shop, staff)
	hash := sha256.Sum256([]byte("managed-staff"))
	exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email','managed-staff@example.org',$2,$3)`, hash[:], org, shop)
	u, err := url.Parse(dsn)
	must(err)
	u.User = url.User(API)
	pool, err := Open(ctx, u.String(), API, "2", 2*time.Second)
	must(err)
	defer pool.Close()
	// The webhook deduplicates update IDs globally per bot. Use bot IDs
	// reserved for this fixture, not the 9400-series from chat_messages.
	managerToken := "9660:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	candidateToken := "9661:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	telegram := &fakeTelegram{manager: "9660", managedNames: map[string]string{"9660": "manager_bot", "9661": "fixture_bot"}, managedTokens: map[int64]string{9661: candidateToken}, secrets: map[string]string{}, fail: map[string]int{}, hooks: map[string]string{}, menus: map[string]string{}}
	svc := &bot.Service{DB: pool, Key: bot.NewKey(), Origin: origin, Shared: 9660, Transport: telegram}
	stores := store.Handler{DB: pool, Origin: origin}
	router := chi.NewRouter()
	bot.Register(router, stores, svc)
	router.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(pool, "9660", "manager-secret", svc, nil))
	root := "/api/v1/stores/" + shop + "/bot/managed"
	send := func(cookie, method, path, body string, secret string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Origin", origin)
		r.Header.Set("Content-Type", "application/json")
		if cookie != "" {
			r.AddCookie(&http.Cookie{Name: "__Host-session", Value: cookie})
		}
		if secret != "" {
			r.Header.Set("X-Telegram-Bot-Api-Secret-Token", secret)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	call := func(cookie, method, path, body string, want int, parts ...string) string {
		t.Helper()
		w := send(cookie, method, path, body, "")
		if w.Code != want {
			t.Fatalf("%s %s: %d want %d: %s", method, path, w.Code, want, w.Body.String())
		}
		for _, v := range parts {
			if !strings.Contains(w.Body.String(), v) {
				t.Fatalf("response missing %q: %s", v, w.Body.String())
			}
		}
		if strings.Contains(w.Body.String(), candidateToken) || strings.Contains(w.Body.String(), managerToken) {
			t.Fatal("token escaped")
		}
		return w.Body.String()
	}
	calls := func(method string) int {
		telegram.mu.Lock()
		defer telegram.mu.Unlock()
		n := 0
		for _, m := range telegram.calls {
			if m == method || method == "" {
				n++
			}
		}
		return n
	}
	const settings = `{"name":"Fixture","username":"fixture_bot"}`
	call("managed-fixture-0", "POST", root, settings, 503, "MANAGED_UNAVAILABLE")
	if calls("") != 0 {
		t.Fatal("disabled manager called Telegram")
	}
	svc.ManagedToken = managerToken
	call("managed-staff", "POST", root, settings, 403)
	call("managed-fixture-1", "POST", root, settings, 404)
	if calls("") != 0 {
		t.Fatal("unauthorized manager called Telegram")
	}
	type response struct {
		Request *bot.ManagedRequest `json:"request"`
	}
	start := func() *bot.ManagedRequest {
		t.Helper()
		var a response
		must(json.Unmarshal([]byte(call("managed-fixture-0", "POST", root, settings, 201)), &a))
		if a.Request == nil || !strings.Contains(a.Request.Link, "?start=manage_") {
			t.Fatal("missing one-time link")
		}
		return a.Request
	}
	update := int64(0)
	msg := func(sender int64, text string, candidate int64, name, secret string) string {
		t.Helper()
		update++
		m := map[string]any{"message_id": update, "date": time.Now().Unix(), "chat": map[string]any{"id": sender, "type": "private"}, "from": map[string]any{"id": sender}, "text": text}
		if candidate > 0 {
			m["managed_bot_created"] = map[string]any{"bot": map[string]any{"id": candidate, "is_bot": true, "username": name}}
		}
		raw, err := json.Marshal(map[string]any{"update_id": update, "message": m})
		must(err)
		w := send("", "POST", "/api/v1/webhooks/telegram/9660", string(raw), secret)
		if secret != "manager-secret" {
			if w.Code != 401 {
				t.Fatal("wrong secret accepted")
			}
			return ""
		}
		if w.Code != 200 {
			t.Fatalf("manager webhook %d: %s", w.Code, w.Body.String())
		}
		if strings.Contains(w.Body.String(), candidateToken) {
			t.Fatal("token escaped manager webhook")
		}
		return w.Body.String()
	}
	// The link opens the private chat with this message.
	command := func(r *bot.ManagedRequest) string {
		_, code, _ := strings.Cut(r.Link, "?start=")
		return "/start " + code
	}
	expired := start()
	exec(`UPDATE tezroq.managed_bot_requests SET expires_at=clock_timestamp()-interval '1 second' WHERE store_id=$1`, shop)
	if strings.Contains(msg(8101, command(expired), 0, "", "manager-secret"), "request_managed_bot") {
		t.Fatal("expired proof accepted")
	}
	req := start()
	if got := msg(8102, "", 9661, "fixture_bot", "manager-secret"); !strings.Contains(got, "Bu bot ulanmadi") {
		t.Fatal("unproved sender accepted")
	}
	if got := msg(8101, command(req), 0, "", "wrong-secret"); got != "" {
		t.Fatal("invalid secret")
	}
	check := msg(8101, command(req), 0, "", "manager-secret")
	if !strings.Contains(check, "request_managed_bot") || !strings.Contains(check, "fixture_bot") {
		t.Fatal("missing creation keyboard", check)
	}
	if strings.Contains(msg(8102, command(req), 0, "", "manager-secret"), "request_managed_bot") {
		t.Fatal("wrong sender replayed proof")
	}
	if strings.Contains(msg(8102, "", 9661, "fixture_bot", "manager-secret"), "Bot yaratildi") {
		t.Fatal("wrong owner accepted")
	}
	if strings.Contains(msg(8101, "", 9661, "other_bot", "manager-secret"), "Bot yaratildi") {
		t.Fatal("wrong username accepted")
	}
	// Cancel after authentic candidate; no token request even if stale confirm follows.
	if got := msg(8101, "", 9661, "fixture_bot", "manager-secret"); !strings.Contains(got, "Bot yaratildi") {
		t.Fatalf("candidate was not recorded: %s", got)
	}
	call("managed-fixture-0", "DELETE", root, "", 200)
	confirm := func(r *bot.ManagedRequest) string { return fmt.Sprintf(`{"id":%q,"bot_id":"9661"}`, r.ID) }
	call("managed-fixture-0", "POST", root+"/confirm", confirm(req), 409, "MANAGED_EXPIRED")
	if calls("getManagedBotToken") != 0 {
		t.Fatal("candidate or cancellation fetched token")
	}
	telegram.pages = map[string]string{"fixture_bot": `<div class="tgme_page_title">`, "free_bot": `<div class="tgme_page_icon">`}
	call("managed-fixture-0", "POST", root, settings, 409, "USERNAME_TAKEN")
	call("managed-fixture-0", "GET", root+"/username?username=@fixture_bot", "", 200, `"status":"taken"`)
	call("managed-fixture-0", "GET", root+"/username?username=free_bot", "", 200, `"status":"available"`)
	call("managed-fixture-0", "GET", root+"/username?username=other_bot", "", 200, `"status":"unknown"`)
	call("managed-fixture-0", "GET", root+"/username?username=../free", "", 200, `"status":"invalid"`)
	call("managed-staff", "GET", root+"/username?username=free_bot", "", 403)
	telegram.pages = nil
	req = start()
	msg(8101, command(req), 0, "", "manager-secret")
	msg(8101, "", 9661, "fixture_bot", "manager-secret")
	// A generic ownership update cannot bind a candidate, but a mismatch
	// can cancel a pending one. No token was retrieved.
	update++
	raw := fmt.Sprintf(`{"update_id":%d,"managed_bot":{"user":{"id":8102},"bot":{"id":9661,"is_bot":true}}}`, update)
	if w := send("", "POST", "/api/v1/webhooks/telegram/9660", raw, "manager-secret"); w.Code != 200 {
		t.Fatalf("ownership update: %d", w.Code)
	}
	call("managed-fixture-0", "POST", root+"/confirm", confirm(req), 409, "MANAGED_EXPIRED")
	req = start()
	msg(8101, command(req), 0, "", "manager-secret")
	msg(8101, "", 9661, "fixture_bot", "manager-secret")
	state := call("managed-fixture-0", "GET", root, "", 200, `"state":"candidate"`)
	if strings.Contains(state, strings.TrimPrefix(command(req), "/start ")) {
		t.Fatal("status leaked proof")
	}
	call("managed-fixture-1", "POST", root+"/confirm", confirm(req), 404)
	call("managed-fixture-0", "POST", root+"/confirm", fmt.Sprintf(`{"id":%q,"bot_id":"9662"}`, req.ID), 409, "MANAGED_EXPIRED")
	if calls("getManagedBotToken") != 0 {
		t.Fatal("wrong owner or bot fetched token")
	}
	// Foreign webhook is never silently taken over by tokenless confirmation.
	telegram.hooks["9661"] = "https://other.example.org/secret"
	call("managed-fixture-0", "POST", root+"/confirm", confirm(req), 409, "BOT_IN_USE")
	if calls("setWebhook") != 0 {
		t.Fatal("foreign webhook overwritten")
	}
	telegram.hooks["9661"] = ""
	// Partial menu sync remains pending, not silently marked ready.
	telegram.fail["setChatMenuButton"] = 500
	call("managed-fixture-0", "POST", root+"/confirm", confirm(req), 200, `"bot_id":"9661"`, `"menu"`)
	before := calls("getManagedBotToken")
	call("managed-fixture-0", "POST", root+"/confirm", confirm(req), 200, `"bot_id":"9661"`)
	if calls("getManagedBotToken") != before {
		t.Fatal("idempotent confirm fetched token again")
	}
	call("managed-fixture-0", "POST", root, settings, 409, "BOT_IN_USE")
	var count int
	var encrypted bool
	must(db.QueryRow(ctx, `SELECT count(*),bool_and(token_cipher<>convert_to($2,'UTF8')) FROM tezroq.store_bots WHERE store_id=$1`, shop, candidateToken).Scan(&count, &encrypted))
	if count != 1 || !encrypted {
		t.Fatal("expected one encrypted managed bot")
	}
	update++
	raw = fmt.Sprintf(`{"update_id":%d,"managed_bot":{"user":{"id":8102},"bot":{"id":9661,"is_bot":true}}}`, update)
	if w := send("", "POST", "/api/v1/webhooks/telegram/9660", raw, "manager-secret"); w.Code != 200 {
		t.Fatalf("connected ownership update: %d", w.Code)
	}
	call("managed-fixture-0", "DELETE", root, "", 200)
	must(db.QueryRow(ctx, `SELECT count(*) FROM tezroq.store_bots WHERE store_id=$1`, shop).Scan(&count))
	if count != 1 {
		t.Fatal("cancel deleted connected bot")
	}
	var audited bool
	must(db.QueryRow(ctx, `SELECT count(*) FILTER(WHERE diff->'state'->>'after'='connected')=1
 AND count(*) FILTER(WHERE diff->'state'->>'after'='cancelled')>=1
 AND bool_and(NOT(diff ? 'proof_digest' OR diff ? 'link_digest' OR diff ? 'token_cipher'))
 FROM tezroq.audit_log WHERE store_id=$1 AND actor_id=$2 AND resource='managed_bot_requests'`, shop, owner).Scan(&audited))
	if !audited {
		t.Fatal("owner actions were not safely audited")
	}
	t.Log("D22/B10/A29: wrong sender/secret/store, expired cancel, exact candidate, foreign webhook, partial sync and replay verified")
}
