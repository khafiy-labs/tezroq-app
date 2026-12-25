package database

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/operator"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// checkQuestions covers KHA-204: the Mini App, the bot and the panel use one
// fact, and a question goes to the seller and its answer to the buyer.
func checkQuestions(t *testing.T, dsn string) {
	const (
		org, other    = "10000000-0000-4000-8000-000000204001", "10000000-0000-4000-8000-000000204002"
		shop, foreign = "20000000-0000-4000-8000-000000204001", "20000000-0000-4000-8000-000000204002"
		owner         = "30000000-0000-4000-8000-000000204001"
		branch        = "d0000000-0000-4000-8000-000000204001"
		warehouse     = "e0000000-0000-4000-8000-000000204001"
		stranger      = "30000000-0000-4000-8000-000000204002"
		token         = "9751:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
		renewed       = "9751:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
		seat          = "stores/" + shop
		chatsPath     = seat + "/chats"
		asking        = "shop/savol/me/chat/inquiries"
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
		s, slug, user := []string{shop, foreign}[i], []string{"savol", "savol-ikki"}[i], []string{owner, stranger}[i]
		exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,$2)`, id, slug)
		exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)`, id, s, slug)
		exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, id, s, branch)
		exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, id, s, branch, warehouse)
		exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,$2)`, user, slug+"@example.org")
		exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')`, id, s, user)
		h := sha256.Sum256([]byte(slug))
		exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email',$2,$3,$4)`, h[:], slug+"@example.org", id, s)
	}
	root := sha256.Sum256([]byte("savol-root"))
	exec(`SELECT tezroq.add_platform_admin('savol-root@example.org')`)
	exec(`INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email','savol-root@example.org')`, root[:])
	defer exec(`DELETE FROM tezroq.outbox WHERE store_id IN ($1,$2)`, shop, foreign)

	telegram := &chatTelegram{secrets: map[string]string{}, next: 5000, files: map[string]string{}}
	bots := &bot.Service{DB: pool, Key: bot.NewKey(), Origin: origin, Transport: telegram}
	build := func(on bool) (http.Handler, *chat.Service) {
		router := chi.NewRouter()
		service := login.Service{DB: pool, Origin: origin, BotBuyer: func(ctx context.Context, id, raw string, now time.Time) (login.Account, []byte, error) {
			return bots.Buyer(ctx, bot.ParseID(id), raw, now)
		}}
		service.Register(router)
		chats := &chat.Service{On: on, Bots: bots}
		stores := store.Handler{DB: pool, Origin: origin, Platform: "/platform/", Chat: chats.Enabled(), Media: &receiptBucket{data: map[string][]byte{}}}
		operator.Register(router, stores, "/admin/", bots)
		cart.Register(router, stores, chats.OrderStatus)
		policy.Register(router, stores, chats.Enabled())
		chat.Register(router, stores, chats)
		router.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(pool, "", "", bots, chats))
		return router, chats
	}
	live, chats := build(true)
	silent, _ := build(false)
	type caller struct{ cookie, telegram string }
	send := func(router http.Handler, c caller, method, path, key, body string) *httptest.ResponseRecorder {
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
	on := func(router http.Handler, c caller, method, path, key, body string, status int, contains ...string) map[string]any {
		t.Helper()
		w := send(router, c, method, path, key, body)
		if w.Code != status {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, status, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("%s %s: missing %s in %s", method, path, part, w.Body)
			}
		}
		out := map[string]any{}
		must(json.Unmarshal(w.Body.Bytes(), &out))
		return out
	}
	call := func(c caller, method, path, key, body string, status int, contains ...string) map[string]any {
		t.Helper()
		return on(live, c, method, path, key, body, status, contains...)
	}
	seller, away, operatorSeat := caller{cookie: "savol"}, caller{cookie: "savol-ikki"}, caller{cookie: "savol-root"}
	connect := func(token string) {
		t.Helper()
		call(operatorSeat, "PUT", "platform/"+seat+"/bot", "", `{"token":"`+token+`"}`, 200, `"pending":[]`)
	}
	connect(token)
	enter := func(id string) caller {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"initData": signedInitData(token, id), "bot": "9751"})
		w := send(live, caller{}, "POST", "auth/telegram", "", string(body))
		if w.Code != 204 {
			t.Fatalf("Mini App login %d %s", w.Code, w.Body)
		}
		return caller{w.Result().Cookies()[0].Value, id}
	}
	updates := 0
	write := func(from, text string) string {
		t.Helper()
		updates++
		r := httptest.NewRequest("POST", "/api/v1/webhooks/telegram/9751", strings.NewReader(fmt.Sprintf(
			`{"update_id":%d,"message":{"message_id":%d,"text":%q,"chat":{"id":%s,"type":"private"},"from":{"id":%s,"first_name":"Ali"}}}`, updates, updates, text, from, from)))
		r.Header.Set("X-Telegram-Bot-Api-Secret-Token", telegram.secrets["9751"])
		w := httptest.NewRecorder()
		live.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("webhook: %d %s", w.Code, w.Body)
		}
		return w.Body.String()
	}
	count := func(sql string, args ...any) (n int) {
		t.Helper()
		must(admin.QueryRow(ctx, sql, args...).Scan(&n))
		return n
	}
	messages := func() int {
		t.Helper()
		return count(`SELECT count(*) FROM tezroq.chat_messages WHERE store_id=$1 AND direction='in'`, shop)
	}
	question := func(text string) string { return fmt.Sprintf(`{"text":%q,"lines":[]}`, text) }
	drain := func() {
		t.Helper()
		for {
			more, err := chats.SendNext(ctx)
			must(err)
			if !more {
				return
			}
		}
	}
	people := 8300
	// agree proves that the Mini App, the panel, the bot and the request for a
	// question all give the same answer to a person who never wrote before.
	agree := func(status, issue, code string) {
		t.Helper()
		open := status == "open"
		call(caller{}, "GET", "shop/savol", "", "", 200, fmt.Sprintf(`"inquiries":%t`, open))
		call(seller, "GET", seat+"/sales-state", "", "", 200, fmt.Sprintf(`"questions":{"status":%q,"issue":%q}`, status, issue), fmt.Sprintf(`"inquiries":%t`, open))
		people++
		app := enter(fmt.Sprint(people))
		before := messages()
		if open {
			call(app, "POST", asking, "first", question("Bormi?"), 200)
		} else {
			call(app, "POST", asking, "first", question("Bormi?"), 409, `"`+code+`"`)
		}
		people++
		id := fmt.Sprint(people)
		write(id, "/start")
		menu, answer := write(id, "/menu"), write(id, "Salom")
		if refused := strings.Contains(answer, "qabul qilmayapti"); refused == open || strings.Contains(menu, "callback_data") != open && !open {
			t.Fatalf("%s: the bot does not agree: menu %s, answer %s", status, menu, answer)
		}
		if got, want := messages()-before, map[bool]int{true: 2}[open]; got != want {
			t.Fatalf("%s: stored %d questions, want %d", status, got, want)
		}
	}
	terms := func(consultation bool) {
		t.Helper()
		exec(`INSERT INTO tezroq.sales_policies(organization_id,store_id,version,terms,actor_id,activated_at)
 SELECT $1,$2,count(*)+1,jsonb_build_object('path','direct','consultation',$4::bool),$3,now() FROM tezroq.sales_policies WHERE store_id=$2`, org, shop, owner, consultation)
	}

	// The full path: a question in the Mini App, an answer in the panel and its
	// delivery through the bot of the store.
	buyer := enter("8201")
	write("8201", "/start")
	call(seller, "GET", chatsPath, "", "", 200, `"items":[]`)
	call(caller{}, "GET", "shop/savol", "", "", 200, `"inquiries":true`)
	var group sync.WaitGroup
	for range 4 {
		group.Go(func() {
			if w := send(live, buyer, "POST", asking, "q-1", question("Tort shanbaga tayyormi?")); w.Code != 200 {
				t.Errorf("parallel question: %d %s", w.Code, w.Body)
			}
		})
	}
	group.Wait()
	if messages() != 1 {
		t.Fatalf("a repeated question is stored %d times", messages())
	}
	asked := call(buyer, "POST", asking, "q-1", question("Tort shanbaga tayyormi?"), 200)
	talk := chatsPath + "/" + asked["conversation_id"].(string)
	call(seller, "GET", chatsPath, "", "", 200, `"unread":1`, asked["conversation_id"].(string))
	call(seller, "GET", talk+"/messages", "", "", 200, "Tort shanbaga tayyormi?")
	call(away, "GET", talk+"/messages", "", "", 404)
	call(away, "POST", talk+"/messages", "steal", `{"text":"x"}`, 404)
	call(away, "GET", seat+"/sales-state", "", "", 404)
	call(seller, "POST", talk+"/messages", "a-1", `{"text":"Ha, tayyor bo‘ladi"}`, 201)
	call(seller, "POST", talk+"/messages", "a-1", `{"text":"Ha, tayyor bo‘ladi"}`, 201)
	drain()
	delivered := func(text string) (n int) {
		for _, c := range telegram.calls() {
			if c.bot == "9751" && c.method == "sendMessage" && c.chat == "8201" && strings.Contains(c.text, text) {
				n++
			}
		}
		return n
	}
	if delivered("Ha, tayyor bo‘ladi") != 1 {
		t.Fatalf("the buyer did not get the answer once: %+v", telegram.calls())
	}
	call(seller, "GET", talk+"/messages", "", "", 200, `"status":"sent"`)

	// The same fact in each state, and the open conversation goes on.
	agree("open", "", "")
	call(seller, "POST", seat+"/sales-state", "", `{"expected_version":0,"state":"paused"}`, 200)
	agree("closed", "", "STORE_CLOSED")
	call(buyer, "POST", asking, "q-1", question("Tort shanbaga tayyormi?"), 200, asked["id"].(string))
	call(buyer, "POST", asking, "q-1", question("Boshqa matn"), 409, "IDEMPOTENCY_KEY_REUSED")
	before := messages()
	if text := write("8201", "Rahmat"); messages() != before+1 {
		t.Fatalf("the open conversation stopped: %s", text)
	}
	call(seller, "POST", talk+"/messages", "a-2", `{"text":"Arzimaydi"}`, 201)
	drain()
	if delivered("Arzimaydi") != 1 {
		t.Fatal("a paused store cannot answer an open conversation")
	}
	exec(`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id) VALUES ($1,$2,2,'live',$3)`, org, shop, owner)
	exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id)
 SELECT organization_id,store_id,version+1,1,jsonb_set(layers,'{storefront,open}','true'),actor_id FROM tezroq.settings_versions WHERE store_id=$1 ORDER BY version DESC LIMIT 1`, shop)
	agree("open", "", "")
	terms(false)
	agree("closed", "", "STORE_CLOSED")
	terms(true)
	exec(`UPDATE tezroq.stores SET suspended_at=now(),suspended_reason='test' WHERE id=$1`, shop)
	agree("closed", "STORE_SUSPENDED", "STORE_CLOSED")
	exec(`UPDATE tezroq.stores SET suspended_at=NULL,suspended_reason=NULL WHERE id=$1`, shop)
	agree("open", "", "")

	// A bot without its webhook brings no message.
	exec(`UPDATE tezroq.store_bots SET pending='{webhook}' WHERE store_id=$1`, shop)
	agree("unavailable", "BOT_CONNECTING", "CHAT_DISABLED")
	exec(`UPDATE tezroq.store_bots SET pending='{}' WHERE store_id=$1`, shop)

	// The first refused token closes the questions until the bot has a new one.
	telegram.set(func(string) (*http.Response, error) {
		return answerWith(401, `{"ok":false,"error_code":401,"description":"Unauthorized"}`), nil
	})
	call(seller, "POST", talk+"/messages", "a-3", `{"text":"Yetmaydi"}`, 201)
	drain()
	call(seller, "GET", talk+"/messages", "", "", 200, "BOT_TOKEN_REVOKED")
	agree("unavailable", "BOT_TOKEN_REVOKED", "CHAT_DISABLED")
	telegram.set(nil)
	connect(renewed)
	call(caller{}, "GET", "shop/savol", "", "", 200, `"inquiries":true`)
	call(seller, "GET", seat+"/sales-state", "", "", 200, `"questions":{"status":"open","issue":""}`)

	// The platform has the messages off.
	on(silent, caller{}, "GET", "shop/savol", "", "", 200, `"inquiries":false`)
	on(silent, seller, "GET", seat+"/sales-state", "", "", 200, `"questions":{"status":"unavailable","issue":"CHAT_DISABLED"}`)
	on(silent, buyer, "POST", asking, "q-off", question("Bormi?"), 409, "CHAT_DISABLED")

	// The other store has no bot, and the bot of this store does not help it.
	call(caller{}, "GET", "shop/savol-ikki", "", "", 200, `"inquiries":false`)
	call(away, "GET", "stores/"+foreign+"/sales-state", "", "", 200, `"questions":{"status":"unavailable","issue":"BOT_NOT_CONNECTED"}`)
	if n := count(`SELECT count(*) FROM tezroq.chat_messages WHERE store_id=$1`, foreign); n != 0 {
		t.Fatalf("%d messages went to another store", n)
	}
}
