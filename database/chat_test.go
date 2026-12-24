package database

import (
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/operator"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// checkChats runs against a fake Telegram. Two organizations have one store
// each, both stores have a bot, and both are also in the shared bot.
func checkChats(t *testing.T, p *pgxpool.Pool, url string) {
	const (
		orgA, shopA   = "10000000-0000-4000-8000-0000000000f1", "20000000-0000-4000-8000-0000000000f1"
		orgB, shopB   = "10000000-0000-4000-8000-0000000000f2", "20000000-0000-4000-8000-0000000000f2"
		owner, buyerA = "30000000-0000-4000-8000-0000000000f1", "30000000-0000-4000-8000-0000000000f2"
		buyerB        = "30000000-0000-4000-8000-0000000000f3"
		branch        = "40000000-0000-4000-8000-0000000000f1"
		first         = "50000000-0000-4000-8000-0000000000f1"
		second        = "50000000-0000-4000-8000-0000000000f2"
		foreign       = "50000000-0000-4000-8000-0000000000f3"
		manual        = "50000000-0000-4000-8000-0000000000f4"
		tokenA        = "9301:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
		tokenB        = "9302:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
		shared        = "9300:ccccccccccccccccccccccccccccccccccc"
		buyer, other  = "8001", "8002"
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
	count := func(sql string, args ...any) (n int) {
		t.Helper()
		if err := admin.QueryRow(ctx, sql, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	session := func(cookie, provider, id string, org, shop any) {
		h := sha256.Sum256([]byte(cookie))
		exec("INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,$2,$3,$4,$5)", h[:], provider, id, org, shop)
	}
	exec("INSERT INTO tezroq.users(id,email) VALUES ($1,'chat-owner@example.org'),($2,NULL),($3,NULL)", owner, buyerA, buyerB)
	exec("SELECT tezroq.add_platform_admin('chat-root@example.org')")
	for _, s := range [][4]string{{orgA, shopA, "chat-a", buyerA}, {orgB, shopB, "chat-b", buyerB}} {
		exec("INSERT INTO tezroq.organizations(id,name) VALUES ($1,$2)", s[0], s[2])
		exec("INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)", s[0], s[1], s[2])
		exec("INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Main')", s[0], s[1], branch)
		exec("INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,name,is_default) VALUES ($1,$2,$3,'Main',true)", s[0], s[1], branch)
		exec("INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')", s[0], s[1], owner)
		exec(`WITH c AS (INSERT INTO tezroq.customers(organization_id,display_name,source) VALUES ($1,'Buyer','telegram') RETURNING id)
 INSERT INTO tezroq.buyers(organization_id,store_id,telegram_id,user_id,customer_id) SELECT $1,$4::uuid,$2,$3::uuid,id FROM c`, s[0], buyer, s[3], s[1])
	}
	place := func(org, shop, id, actor string) {
		t.Helper()
		h := sha256.Sum256([]byte(id))
		exec("INSERT INTO tezroq.reservations(organization_id,store_id,id,actor_id,batch_hash,expires_at,status) VALUES ($1,$2,$3,$4,$5,now(),'confirmed')", org, shop, id, actor, h[:])
		exec(`INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total,branch_id)
 VALUES ($1,$2,$3,$4,$6,$5,$3,'fixture','UZS',0,$7)`, org, shop, id, actor, h[:], "chat-"+id, branch)
		exec("INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason) VALUES ($1,$2,$3,1,$4,'pending','fixture')", org, shop, id, actor)
	}
	place(orgA, shopA, first, buyerA)
	place(orgA, shopA, manual, owner)
	place(orgB, shopB, foreign, buyerB)
	session("chat-owner", "email", "chat-owner@example.org", orgA, shopA)
	session("chat-owner-b", "email", "chat-owner@example.org", orgB, shopB)
	session("chat-root", "email", "chat-root@example.org", nil, nil)
	session("chat-buyer", "telegram", buyer, nil, nil)
	session("chat-other", "telegram", other, nil, nil)
	session("chat-buyer-a", "telegram", buyer, nil, nil)
	h := sha256.Sum256([]byte("chat-buyer-a"))

	defer exec("DELETE FROM tezroq.outbox WHERE store_id IN ($1,$2)", shopA, shopB)

	telegram := &fakeTelegram{secrets: map[string]string{}, fail: map[string]int{}}
	bots := &bot.Service{DB: p, Key: bot.NewKey(), Origin: platOrigin, Shared: 9300, Transport: telegram}
	chats := &chat.Service{Bots: bots, Token: shared}
	stores := store.Handler{DB: p, Origin: platOrigin, Platform: "/platform/"}
	router := chi.NewRouter()
	operator.Register(router, stores, "/admin/", bots)
	chat.Register(router, stores, chats)
	router.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(p, "9300", "shared-secret", bots, chats))
	send := func(cookie, account, method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		req.Header.Set("Origin", platOrigin)
		req.Header.Set("X-Telegram-User", account)
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: cookie})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	call := func(cookie, account, method, path, body string, want int, contains string) string {
		t.Helper()
		w := send(cookie, account, method, path, body)
		if w.Code != want || !strings.Contains(w.Body.String(), contains) {
			t.Fatalf("%s %s: got %d want %d %s: %s", method, path, w.Code, want, contains, w.Body)
		}
		if strings.Contains(w.Body.String(), "aaaaaaaa") || strings.Contains(w.Body.String(), "cccccccc") {
			t.Fatalf("%s %s returned a token", method, path)
		}
		return w.Body.String()
	}
	call("chat-root", "", "PUT", "platform/stores/"+shopA+"/bot", `{"token":"`+tokenA+`"}`, 200, `"pending":[]`)
	call("chat-root", "", "PUT", "platform/stores/"+shopB+"/bot", `{"token":"`+tokenB+`"}`, 200, `"pending":[]`)
	exec("UPDATE tezroq.sessions SET bot_id=9301,created_at=now() WHERE digest=$1", h[:])

	type answer struct {
		Method, Text string
		Markup       struct {
			Rows [][]struct {
				Text string
				Data string `json:"callback_data"`
			} `json:"inline_keyboard"`
		} `json:"reply_markup"`
	}
	secrets := map[string]string{"9300": "shared-secret", "9301": telegram.secrets["9301"], "9302": telegram.secrets["9302"]}
	updates := 0
	raw := func(id, body string) answer {
		t.Helper()
		req := httptest.NewRequest("POST", "/api/v1/webhooks/telegram/"+id, strings.NewReader(body))
		req.Header.Set("X-Telegram-Bot-Api-Secret-Token", secrets[id])
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		var a answer
		if w.Code != 200 || w.Body.Len() > 0 && json.Unmarshal(w.Body.Bytes(), &a) != nil {
			t.Fatalf("webhook %s: %d %s", id, w.Code, w.Body)
		}
		return a
	}
	event := func(id, body string) answer {
		t.Helper()
		updates++
		return raw(id, `{"update_id":`+strconv.Itoa(updates)+`,`+body+`}`)
	}
	text := func(id, from, text string) answer {
		t.Helper()
		return event(id, `"message":{"text":"`+text+`","chat":{"id":`+from+`,"type":"private"},"from":{"id":`+from+`}}`)
	}
	press := func(id, from, data string) string {
		t.Helper()
		return event(id, `"callback_query":{"id":"cb","from":{"id":`+from+`},"data":"`+data+`"}`).Text
	}
	member := func(id, from, status string) {
		t.Helper()
		event(id, `"my_chat_member":{"chat":{"id":`+from+`,"type":"private"},"from":{"id":`+from+`},"new_chat_member":{"status":"`+status+`"}}`)
	}
	want := func(a answer, parts ...string) {
		t.Helper()
		for _, part := range parts {
			if !strings.Contains(a.Text, part) {
				t.Fatalf("missing %q in %+v", part, a)
			}
		}
	}
	const linkA, linkB = "shop/chat-a/me/chat", "shop/chat-b/me/chat"
	start := func(cookie, account, path, order, bot string) string {
		t.Helper()
		var out struct{ URL string }
		body := call(cookie, account, "POST", path, `{"order_id":"`+order+`"}`, 201, "https://t.me/"+bot+"?start=")
		if err := json.Unmarshal([]byte(body), &out); err != nil {
			t.Fatal(err)
		}
		_, token, _ := strings.Cut(out.URL, "?start=")
		return "/start " + token
	}
	orderA, orderB := "stores/"+shopA+"/orders/"+first+"/chat", "stores/"+shopB+"/orders/"+foreign+"/chat"

	// While chats are off, the bots behave as before and store nobody.
	call("chat-buyer", buyer, "GET", linkA, "", 200, `"enabled":false`)
	call("chat-buyer", buyer, "POST", linkA, `{}`, 409, "CHAT_DISABLED")
	call("chat-owner", "", "GET", orderA, "", 200, `"enabled":false`)
	want(text("9301", buyer, "/start"), "chat-a")
	if a := text("9300", buyer, "/start"); a.Text != "" || count("SELECT count(*) FROM tezroq.buyer_chats") != 0 {
		t.Fatalf("chats are off: %+v", a)
	}
	chats.On = true

	// Only the session of the account gets a link, and only for its own order.
	call("chat-buyer", other, "POST", linkA, `{}`, 401, "UNAUTHORIZED")
	call("chat-owner", "", "POST", linkA, `{}`, 401, "UNAUTHORIZED")
	call("chat-buyer", buyer, "POST", "shop/yo-q/me/chat", `{}`, 404, "NOT_FOUND")
	call("chat-buyer", buyer, "POST", linkA, `{"order_id":"`+foreign+`"}`, 404, "ORDER_NOT_FOUND")
	call("chat-other", other, "POST", linkA, `{"order_id":"`+first+`"}`, 404, "ORDER_NOT_FOUND")
	call("chat-buyer", buyer, "POST", linkA, `{"username":"x"}`, 400, "INVALID_JSON")
	call("chat-buyer-a", buyer, "POST", linkB, `{}`, 401, "UNAUTHORIZED")
	call("chat-buyer", buyer, "GET", linkA, "", 200, `"state":"not_started"`)
	call("chat-owner", "", "GET", orderA, "", 200, `"state":"not_started"`)
	call("chat-owner", "", "POST", orderA+"/check", "", 409, "CHAT_NOT_STARTED")
	call("chat-owner", "", "GET", "stores/"+shopA+"/orders/"+manual+"/chat", "", 200, `"state":"no_telegram"`)
	call("chat-owner", "", "GET", "stores/"+shopA+"/orders/"+foreign+"/chat", "", 404, "ORDER_NOT_FOUND")
	call("chat-owner", "", "GET", orderB, "", 404, "STORE_NOT_FOUND")
	call("chat-buyer", buyer, "GET", orderA, "", 401, "")

	// An unknown chat has no destination, and a stolen link does nothing.
	want(text("9300", buyer, "salom"), "Avval do‘konni oching")
	link := start("chat-buyer", buyer, linkA, first, "bot_9300")
	want(text("9300", other, link), "sizga tegishli emas")
	want(text("9302", other, link), "chat-b")
	if n := count("SELECT count(*) FROM tezroq.buyer_chats WHERE store_id=$1", shopA); n != 0 {
		t.Fatalf("a stolen link opened %d chats", n)
	}
	// A link works once, and a repeated update changes nothing.
	want(text("9300", buyer, link), "chat-a", "#"+first[28:])
	if a := raw("9300", `{"update_id":`+strconv.Itoa(updates)+`,"message":{"text":"`+link+`","chat":{"id":8001,"type":"private"},"from":{"id":8001}}}`); a.Text != "" {
		t.Fatalf("a repeated update got an answer: %+v", a)
	}
	want(text("9300", buyer, link), "eskirgan")
	exec("UPDATE tezroq.chat_links SET used_at=NULL,expires_at=now()")
	want(text("9300", buyer, link), "eskirgan")
	call("chat-buyer", buyer, "GET", linkA, "", 200, `"state":"linked"`)
	call("chat-owner", "", "GET", orderA, "", 200, `"state":"linked"`)

	// The only destination is certain.
	exec("UPDATE tezroq.buyer_chats SET selected_at=NULL,order_id=NULL")
	want(text("9300", buyer, "salom"), "Xabar sotuvchiga yuborildi", "chat-a", "#"+first[28:])

	// One buyer with several orders in two stores must choose.
	place(orgA, shopA, second, buyerA)
	want(text("9300", buyer, start("chat-buyer", buyer, linkB, "", "bot_9300")), "chat-b")
	want(text("9300", buyer, "salom"), "chat-b", "umumiy savol")
	exec("UPDATE tezroq.buyer_chats SET selected_at=selected_at-interval '13 hours'")
	a := text("9300", buyer, "salom")
	want(a, "qaysi do‘kon")
	buttons := map[string]string{}
	for _, row := range a.Markup.Rows {
		buttons[row[0].Text] = row[0].Data
		if len(row[0].Data) > 64 {
			t.Fatalf("Telegram refuses the button %s", row[0].Data)
		}
	}
	pick := "chat-a · buyurtma #" + second[28:]
	if len(buttons) != 5 || buttons[pick] == "" || buttons["chat-b · umumiy savol"] == "" {
		t.Fatalf("choices %v", buttons)
	}
	// Buttons of another account, order or bot do nothing.
	for _, bad := range []string{
		press("9300", other, buttons[pick]), press("9302", buyer, buttons[pick]), press("9300", buyer, "chat:x:"),
		press("9300", buyer, chat.Place{Shop: shopA, Order: foreign}.Button()), press("9300", buyer, chat.Place{Shop: shopA, Order: manual}.Button()),
	} {
		if !strings.Contains(bad, "ishlamaydi") {
			t.Fatalf("a foreign button worked: %s", bad)
		}
	}
	if got := press("9300", buyer, buttons[pick]); !strings.Contains(got, pick) {
		t.Fatal(got)
	}
	want(text("9300", buyer, "salom"), pick)
	// The menu offers every place again, and the store does not get the command.
	stored := count("SELECT count(*) FROM tezroq.chat_messages")
	a = text("9300", buyer, "/menu")
	if want(a, "Nima haqida"); len(a.Markup.Rows) != 5 {
		t.Fatalf("menu %+v", a)
	}
	want(text("9300", other, "/menu"), "Avval do‘konni oching")
	if count("SELECT count(*) FROM tezroq.chat_messages") != stored {
		t.Fatal("the store got the menu command")
	}
	if n := count("SELECT count(*) FROM tezroq.buyer_chats WHERE bot_id=9300 AND telegram_id=$1 AND selected_at IS NOT NULL", buyer); n != 1 {
		t.Fatalf("%d stores are selected", n)
	}

	// The bot of a store knows its store. The Mini App of that bot links to it.
	want(text("9302", buyer, "/start"), "chat-b")
	if a = text("9302", buyer, "/menu"); len(a.Markup.Rows) != 2 {
		t.Fatalf("the menu of a store bot %+v", a)
	}
	want(text("9302", buyer, "salom"), "chat-b", "#"+foreign[28:])
	want(text("9301", buyer, start("chat-buyer-a", buyer, linkA, second, "bot_9301")), pick)
	want(text("9301", buyer, "salom"), pick)

	// A block closes only the chats of that bot, and a message opens them again.
	member("9300", buyer, "kicked")
	call("chat-buyer", buyer, "GET", linkA, "", 200, `"state":"blocked"`)
	call("chat-buyer", buyer, "GET", linkB, "", 200, `"state":"blocked"`)
	call("chat-buyer-a", buyer, "GET", linkA, "", 200, `"state":"linked"`)
	call("chat-owner", "", "GET", orderA, "", 200, `"state":"linked"`)
	member("9300", buyer, "member")
	call("chat-buyer", buyer, "GET", linkA, "", 200, `"state":"linked"`)

	// Telegram refuses the call, so the panel must not say that it was sent.
	call("chat-owner", "", "POST", orderA+"/check", "", 200, `"sent":true`)
	telegram.fail["sendChatAction"] = 502
	call("chat-owner", "", "POST", orderA+"/check", "", 200, `{"error":"BOT_UNAVAILABLE","sent":false,"state":"linked"}`)
	telegram.fail["sendChatAction"] = 403
	member("9300", buyer, "kicked")
	call("chat-owner", "", "POST", orderA+"/check", "", 200, `{"error":"BOT_BLOCKED","sent":false,"state":"blocked"}`)
	call("chat-owner", "", "GET", orderA, "", 200, `"state":"blocked"`)
	delete(telegram.fail, "sendChatAction")
	want(text("9301", buyer, "/start"), "chat-a")
	call("chat-owner", "", "GET", orderA, "", 200, `"state":"linked"`)

	// Without its bot the chat is lost, while the shared bot is still blocked.
	call("chat-root", "", "DELETE", "platform/stores/"+shopA+"/bot", "", 200, `"bot":null`)
	call("chat-owner", "", "GET", orderA, "", 200, `"state":"blocked"`)

	// The limits stop a flood of links and messages.
	exec("DELETE FROM tezroq.chat_links")
	for range 10 {
		start("chat-buyer", buyer, linkB, "", "bot_9300")
	}
	call("chat-buyer", buyer, "POST", linkB, `{}`, 429, "TOO_MANY_LINKS")
	silent := false
	for range 25 {
		silent = text("9300", other, "salom").Text == ""
	}
	if !silent {
		t.Fatal("a flood got an answer")
	}
}
