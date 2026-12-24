package database

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/operator"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

func (b *receiptBucket) Get(_ context.Context, key string, _ int64) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	data, ok := b.data[key]
	if !ok || b.fail {
		return nil, errors.New("no object")
	}
	return data, nil
}

type sentCall struct{ bot, method, chat, text, reply, photo string }

// chatTelegram records what the bots send. fault replaces one answer.
type chatTelegram struct {
	mu      sync.Mutex
	secrets map[string]string
	sent    []sentCall
	next    int
	fault   func(method string) (*http.Response, error)
	files   map[string]string
}

func answerWith(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}
}

func (f *chatTelegram) RoundTrip(r *http.Request) (*http.Response, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if path, ok := strings.CutPrefix(r.URL.Path, "/file/bot"); ok {
		_, name, _ := strings.Cut(path, "/")
		if f.fault != nil {
			return f.fault("file")
		}
		return answerWith(200, f.files[name]), nil
	}
	token, method, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/bot"), "/")
	id, _, _ := strings.Cut(token, ":")
	if f.fault != nil && (method == "sendMessage" || method == "sendPhoto" || method == "getFile") {
		return f.fault(method)
	}
	switch method {
	case "getMe":
		return answerWith(200, `{"ok":true,"result":{"id":`+id+`,"is_bot":true,"username":"bot_`+id+`"}}`), nil
	case "setWebhook":
		var in struct {
			Secret string `json:"secret_token"`
		}
		_ = json.NewDecoder(r.Body).Decode(&in)
		f.secrets[id] = in.Secret
	case "sendMessage":
		var in struct {
			Chat  int64  `json:"chat_id"`
			Text  string `json:"text"`
			Mode  string `json:"parse_mode"`
			Reply struct {
				ID int `json:"message_id"`
			} `json:"reply_parameters"`
		}
		if json.NewDecoder(r.Body).Decode(&in) != nil || in.Mode != "" {
			return answerWith(400, `{"ok":false}`), nil
		}
		f.sent = append(f.sent, sentCall{id, method, strconv.FormatInt(in.Chat, 10), in.Text, strconv.Itoa(in.Reply.ID), ""})
		f.next++
		return answerWith(200, `{"ok":true,"result":{"message_id":`+strconv.Itoa(f.next)+`}}`), nil
	case "sendPhoto":
		file, _, err := r.FormFile("photo")
		if err != nil {
			return answerWith(400, `{"ok":false}`), nil
		}
		data, _ := io.ReadAll(file)
		f.sent = append(f.sent, sentCall{id, method, r.FormValue("chat_id"), r.FormValue("caption"), r.FormValue("reply_parameters"), string(data)})
		f.next++
		return answerWith(200, `{"ok":true,"result":{"message_id":`+strconv.Itoa(f.next)+`}}`), nil
	case "getFile":
		return answerWith(200, `{"ok":true,"result":{"file_path":"photos/file_1.jpg","file_size":10}}`), nil
	}
	return answerWith(200, `{"ok":true,"result":{}}`), nil
}

func (f *chatTelegram) set(fault func(string) (*http.Response, error)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.fault = fault
}

func (f *chatTelegram) calls() []sentCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]sentCall{}, f.sent...)
}

type chatMessage struct {
	ID, Seq, Direction, Text, Status, Error string
	Order                                   *string `json:"order_id"`
	Reply                                   *string `json:"reply_to"`
	Photo                                   *struct{ ID, Status, Error string }
}

type chatPage struct {
	Items []chatMessage
	Next  *string `json:"next_cursor"`
	Last  string  `json:"last_seq"`
	More  bool    `json:"more_after"`
}

// checkChatMessages covers both directions of the chat, its queue and who may
// read it. Two organizations share one bot and each has its own bot.
func checkChatMessages(t *testing.T, p *pgxpool.Pool, url string) {
	const (
		orgA, shopA   = "10000000-0000-4000-8000-0000000000d1", "20000000-0000-4000-8000-0000000000d1"
		orgB, shopB   = "10000000-0000-4000-8000-0000000000d2", "20000000-0000-4000-8000-0000000000d2"
		owner, buyerA = "30000000-0000-4000-8000-0000000000d1", "30000000-0000-4000-8000-0000000000d2"
		buyerB        = "30000000-0000-4000-8000-0000000000d3"
		staff, purse  = "30000000-0000-4000-8000-0000000000d4", "30000000-0000-4000-8000-0000000000d5"
		branch        = "40000000-0000-4000-8000-0000000000d1"
		orderA        = "50000000-0000-4000-8000-0000000000d1"
		orderB        = "50000000-0000-4000-8000-0000000000d2"
		tokenA        = "9401:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
		tokenB        = "9402:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
		shared        = "9400:ccccccccccccccccccccccccccccccccccc"
		buyer         = "8101"
	)
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot inspect disposable database")
	}
	defer admin.Close(ctx)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		_, err := admin.Exec(ctx, sql, args...)
		must(err)
	}
	count := func(sql string, args ...any) (n int) {
		t.Helper()
		must(admin.QueryRow(ctx, sql, args...).Scan(&n))
		return n
	}
	session := func(cookie, email string, org, shop any) {
		h := sha256.Sum256([]byte(cookie))
		exec("INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email',$2,$3,$4)", h[:], email, org, shop)
	}
	exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,'msg-owner@example.org'),($2,NULL),($3,NULL),($4,'msg-staff@example.org'),($5,'msg-purse@example.org')`, owner, buyerA, buyerB, staff, purse)
	exec("SELECT tezroq.add_platform_admin('msg-root@example.org')")
	for _, s := range [][5]string{{orgA, shopA, "msg-a", buyerA, orderA}, {orgB, shopB, "msg-b", buyerB, orderB}} {
		exec("INSERT INTO tezroq.organizations(id,name) VALUES ($1,$2)", s[0], s[2])
		exec("INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)", s[0], s[1], s[2])
		exec("INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Main')", s[0], s[1], branch)
		exec("INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')", s[0], s[1], owner)
		exec(`WITH c AS (INSERT INTO tezroq.customers(organization_id,display_name,source) VALUES ($1,$4,'telegram') RETURNING id)
 INSERT INTO tezroq.buyers(organization_id,store_id,telegram_id,user_id,customer_id) SELECT $1,$5::uuid,$2,$3::uuid,id FROM c`, s[0], buyer, s[3], "Buyer "+s[2], s[1])
		h := sha256.Sum256([]byte(s[4]))
		exec("INSERT INTO tezroq.reservations(organization_id,store_id,id,actor_id,batch_hash,expires_at,status) VALUES ($1,$2,$3,$4,$5,now(),'confirmed')", s[0], s[1], s[4], s[3], h[:])
		exec(`INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total,branch_id)
 VALUES ($1,$2,$3,$4,$6,$5,$3,'fixture','UZS',0,$7)`, s[0], s[1], s[4], s[3], h[:], "msg-"+s[4], branch)
		exec("INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason) VALUES ($1,$2,$3,1,$4,'pending','fixture')", s[0], s[1], s[4], s[3])
	}
	exec("INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'seller'),($1,$2,$4,'finance')", orgA, shopA, staff, purse)
	session("msg-owner", "msg-owner@example.org", orgA, shopA)
	session("msg-owner-b", "msg-owner@example.org", orgB, shopB)
	session("msg-staff", "msg-staff@example.org", orgA, shopA)
	session("msg-purse", "msg-purse@example.org", orgA, shopA)
	session("msg-root", "msg-root@example.org", nil, nil)

	defer exec("DELETE FROM tezroq.outbox WHERE store_id IN ($1,$2)", shopA, shopB)

	telegram := &chatTelegram{secrets: map[string]string{}, next: 1000, files: map[string]string{}}
	bucket := &receiptBucket{data: map[string][]byte{}}
	bots := &bot.Service{DB: p, Key: bot.NewKey(), Origin: platOrigin, Shared: 9400, Transport: telegram}
	chats := &chat.Service{On: true, Bots: bots, Token: shared, Files: bucket}
	stores := store.Handler{DB: p, Origin: platOrigin, Platform: "/platform/", Media: bucket}
	router := chi.NewRouter()
	operator.Register(router, stores, "/admin/", bots)
	chat.Register(router, stores, chats)
	cart.Register(router, stores, chats.OrderStatus)
	router.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(p, "9400", "shared-secret", bots, chats))
	send := func(cookie, method, path, key, typ, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		req.Header.Set("Origin", platOrigin)
		req.Header.Set("Content-Type", typ)
		req.Header.Set("Idempotency-Key", key)
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: cookie})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	call := func(cookie, method, path, key, body string, want int, contains ...string) string {
		t.Helper()
		w := send(cookie, method, path, key, "application/json", body)
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, want, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("%s %s: missing %s in %s", method, path, part, w.Body)
			}
		}
		for _, secret := range []string{"aaaaaaaa", "cccccccc", "api.telegram.org", "file_1.jpg"} {
			if strings.Contains(w.Body.String(), secret) {
				t.Fatalf("%s %s returned %s", method, path, secret)
			}
		}
		return w.Body.String()
	}
	read := func(body string, into any) {
		t.Helper()
		must(json.Unmarshal([]byte(body), into))
	}
	call("msg-root", "PUT", "platform/stores/"+shopA+"/bot", "", `{"token":"`+tokenA+`"}`, 200, `"pending":[]`)
	call("msg-root", "PUT", "platform/stores/"+shopB+"/bot", "", `{"token":"`+tokenB+`"}`, 200, `"pending":[]`)
	secrets := map[string]string{"9400": "shared-secret", "9401": telegram.secrets["9401"], "9402": telegram.secrets["9402"]}
	raw := func(id, body string) string {
		t.Helper()
		req := httptest.NewRequest("POST", "/api/v1/webhooks/telegram/"+id, strings.NewReader(body))
		req.Header.Set("X-Telegram-Bot-Api-Secret-Token", secrets[id])
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != 200 {
			t.Fatalf("webhook %s: %d %s", id, w.Code, w.Body)
		}
		return w.Body.String()
	}
	updates := 0
	update := func(content string) string {
		updates++
		n := strconv.Itoa(updates)
		return `{"update_id":` + n + `,"message":{"message_id":` + n + `,` + content + `,"chat":{"id":` + buyer + `,"type":"private"},"from":{"id":` + buyer + `,"first_name":"Ali <b>","last_name":"V"}}}`
	}
	link := func(org, shop, id string) {
		exec(`INSERT INTO tezroq.buyer_chats(organization_id,store_id,bot_id,telegram_id) VALUES($1,$2,$3,$4)`, org, shop, id, buyer)
	}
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
	const rootA, rootB = "stores/" + shopA + "/chats", "stores/" + shopB + "/chats"

	// The store can write first after the buyer opened the bot, but not before.
	call("msg-owner", "POST", "stores/"+shopA+"/orders/"+orderA+"/chat", "", "", 409, "CHAT_NOT_STARTED")
	link(orgA, shopA, "9401")
	var opened struct {
		ID string `json:"conversation_id"`
	}
	read(call("msg-owner", "POST", "stores/"+shopA+"/orders/"+orderA+"/chat", "", "", 200, `"state":"linked"`), &opened)
	call("msg-owner", "GET", rootA, "", "", 200, `"items":[]`)
	one := rootA + "/" + opened.ID

	// A repeated update stores one message, also in parallel. Text is plain.
	body := update(`"text":"<script>alert(1)</script> \u0000salom"`)
	var group sync.WaitGroup
	for range 5 {
		group.Go(func() {
			req := httptest.NewRequest("POST", "/api/v1/webhooks/telegram/9401", strings.NewReader(body))
			req.Header.Set("X-Telegram-Bot-Api-Secret-Token", secrets["9401"])
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code != 200 {
				t.Errorf("parallel update: %d", w.Code)
			}
		})
	}
	group.Wait()
	if got := raw("9401", update(`"text":"ikkinchi"`)); got != "" {
		t.Fatalf("the bot repeated itself: %s", got)
	}
	if got := raw("9401", update(`"voice":{"file_id":"v"}`)); !strings.Contains(got, "yuborilmadi") {
		t.Fatalf("an unsupported message looks sent: %s", got)
	}
	page := func(query string) (out chatPage) {
		t.Helper()
		read(call("msg-owner", "GET", one+"/messages"+query, "", "", 200), &out)
		return out
	}
	got := page("")
	if len(got.Items) != 2 || got.Items[0].Text != "<script>alert(1)</script> salom" || got.Items[0].Direction != "in" || got.Items[0].Status != "received" ||
		*got.Items[0].Order != orderA || got.Items[1].Text != "ikkinchi" {
		t.Fatalf("stored messages %+v", got)
	}
	if text := call("msg-owner", "GET", one+"/messages", "", "", 200); strings.Contains(text, "<script>") {
		t.Fatal("the response holds raw markup")
	}
	call("msg-staff", "GET", rootA, "", "", 200, `"unread":2`, `"unread_chats":1`, `"name":"Buyer msg-a"`, `"direction":"in"`)

	// A photo waits for its download and then opens only with a short address.
	telegram.files["photos/file_1.jpg"] = receiptImage(10)
	raw("9401", update(`"caption":"mana rasm","photo":[{"file_id":"small","width":90,"height":90,"file_size":9},{"file_id":"big","width":900,"height":900,"file_size":99},{"file_id":"huge","width":9000,"height":9000,"file_size":99999999}]`))
	if n := count("SELECT count(*) FROM tezroq.chat_photos WHERE store_id=$1 AND file_id='big'", shopA); n != 1 {
		t.Fatal("wrong photo size")
	}
	photo := page("").Items[2]
	view := one + "/photos/" + photo.Photo.ID
	call("msg-owner", "GET", view, "", "", 409, "PHOTO_NOT_READY")
	telegram.set(func(string) (*http.Response, error) { return answerWith(502, ""), nil })
	fetch := func() {
		t.Helper()
		exec("UPDATE tezroq.chat_photos SET next_attempt_at=now()")
		if more, err := chats.FetchNext(ctx); err != nil || !more {
			t.Fatal(more, err)
		}
	}
	fetch()
	if photo = page("").Items[2]; photo.Photo.Status != "pending" || photo.Photo.Error != "BOT_UNAVAILABLE" || photo.Text != "mana rasm" {
		t.Fatalf("a failed download %+v", photo)
	}
	telegram.set(nil)
	fetch()
	call("msg-staff", "GET", view, "", "", 200, "/chat/"+photo.Photo.ID+"?signature=x\\u0026private=1", "preview_url")
	if n := count("SELECT count(*) FROM tezroq.media WHERE store_id=$1", shopA); n != 0 || len(bucket.data) != 2 {
		t.Fatalf("a chat photo is in the shared media: %d, %d objects", n, len(bucket.data))
	}
	// A file that is not an image never reaches the storage.
	telegram.files["photos/file_1.jpg"] = "<svg onload=alert(1)>"
	raw("9401", update(`"photo":[{"file_id":"bad","width":9,"height":9}]`))
	fetch()
	if bad := page("").Items[3].Photo; bad.Status != "failed" || bad.Error != "INVALID_IMAGE" || len(bucket.data) != 2 {
		t.Fatalf("a wrong file %+v", bad)
	}

	// Reading marks only what the member saw.
	call("msg-staff", "POST", one+"/read", "", `{"seq":"3"}`, 200, `"unread":1`)
	call("msg-staff", "POST", one+"/read", "", `{"seq":"1"}`, 200, `"unread":1`)
	call("msg-staff", "POST", one+"/read", "", `{"seq":"99"}`, 422, "seq")

	// Another store, role or session gets nothing.
	call("msg-owner-b", "GET", rootA, "", "", 404, "STORE_NOT_FOUND")
	call("msg-owner-b", "GET", rootB, "", "", 200, `"items":[]`)
	for _, path := range []string{"", "/messages", "/photos/" + photo.Photo.ID} {
		call("msg-owner-b", "GET", rootB+"/"+opened.ID+path, "", "", 404)
	}
	call("msg-owner-b", "POST", rootB+"/"+opened.ID+"/messages", "k", `{"text":"x"}`, 404, "CHAT_NOT_FOUND")
	call("msg-owner-b", "DELETE", rootB+"/"+opened.ID, "", "", 404, "CHAT_NOT_FOUND")
	call("msg-purse", "GET", one, "", "", 403, "FORBIDDEN")
	call("msg-purse", "POST", one+"/messages", "k", `{"text":"x"}`, 403, "FORBIDDEN")
	call("msg-staff", "DELETE", one, "", "", 403, "FORBIDDEN")
	call("nobody", "GET", rootA, "", "", 401)

	// Parallel requests with one key make one message and one send.
	call("msg-owner", "POST", one+"/messages", "", `{"text":"x"}`, 422, "Idempotency-Key")
	call("msg-owner", "POST", one+"/messages", "k0", `{"text":"  "}`, 422, "text")
	call("msg-owner", "POST", one+"/messages", "k0", `{"text":"`+strings.Repeat("a", 4097)+`"}`, 422, "text")
	call("msg-owner", "POST", one+"/messages", "k0", `{"text":"x","order_id":"`+orderB+`"}`, 422, "order_id")
	reply := `{"text":"Assalomu <b>alaykum</b>","reply_to":"` + got.Items[1].ID + `","order_id":"` + orderA + `"}`
	for range 8 {
		group.Go(func() {
			if w := send("msg-owner", "POST", one+"/messages", "k1", "application/json", reply); w.Code != 201 {
				t.Errorf("parallel send: %d %s", w.Code, w.Body)
			}
		})
	}
	group.Wait()
	call("msg-owner", "POST", one+"/messages", "k1", `{"text":"boshqa"}`, 409, "IDEMPOTENCY_KEY_REUSED")
	call("msg-owner", "POST", one+"/messages", "k2", `{"text":"keyingi"}`, 201, `"status":"pending"`)
	for range 6 {
		group.Go(func() {
			for more := true; more; {
				var err error
				if more, err = chats.SendNext(ctx); err != nil {
					t.Error(err)
				}
			}
		})
	}
	group.Wait()
	drain()
	sent := telegram.calls()
	if len(sent) != 2 || sent[0] != (sentCall{"9401", "sendMessage", buyer, "Assalomu <b>alaykum</b>", "2", ""}) || sent[1].text != "keyingi" {
		t.Fatalf("sent %+v", sent)
	}
	latest := func() chatMessage {
		t.Helper()
		items := page("").Items
		return items[len(items)-1]
	}
	if m := latest(); m.Status != "sent" || m.Text != "keyingi" || m.Error != "" {
		t.Fatalf("after the send %+v", m)
	}

	// A photo of the store goes out as a file.
	upload := func(typ, data string, want int) string {
		t.Helper()
		w := send("msg-owner", "POST", one+"/photos", "", typ, data)
		var out struct{ ID string }
		if w.Code != want || want == 201 && json.Unmarshal(w.Body.Bytes(), &out) != nil {
			t.Fatalf("upload: %d %s", w.Code, w.Body)
		}
		return out.ID
	}
	upload("image/png", "not an image", 422)
	picture := receiptImage(77)
	fresh := upload("image/png", picture, 201)
	call("msg-staff", "POST", one+"/messages", "k3", `{"photo_id":"`+fresh+`"}`, 422, "photo_id")
	call("msg-owner", "POST", one+"/messages", "k3", `{"photo_id":"`+fresh+`","text":"`+strings.Repeat("a", 1025)+`"}`, 422, "text")
	call("msg-owner", "POST", one+"/messages", "k3", `{"photo_id":"`+fresh+`","text":"mana"}`, 201)
	call("msg-owner", "POST", one+"/messages", "k4", `{"photo_id":"`+fresh+`"}`, 422, "photo_id")
	bucket.fail = true
	drain()
	bucket.fail = false
	if m := latest(); m.Status != "retry" || m.Error != "MEDIA_UNAVAILABLE" {
		t.Fatalf("without the storage %+v", m)
	}
	due := func() {
		t.Helper()
		exec("UPDATE tezroq.chat_messages SET next_attempt_at=now() WHERE status='retry'")
		drain()
	}
	due()
	if sent = telegram.calls(); len(sent) != 3 || sent[2].method != "sendPhoto" || sent[2].photo != picture || sent[2].text != "mana" {
		t.Fatalf("photo: %d calls", len(sent))
	}

	// 429 waits as long as Telegram asks, and the next message waits too.
	compose := func(key, text string) {
		t.Helper()
		call("msg-owner", "POST", one+"/messages", key, `{"text":"`+text+`"}`, 201)
	}
	telegram.set(func(string) (*http.Response, error) {
		return answerWith(429, `{"ok":false,"parameters":{"retry_after":120}}`), nil
	})
	compose("k5", "birinchi")
	compose("k6", "ikkinchi")
	drain()
	telegram.set(nil)
	drain()
	if n := count(`SELECT count(*) FROM tezroq.chat_messages WHERE store_id=$1 AND (body='birinchi' AND status='retry' AND error_code='BOT_RATE_LIMITED'
 AND next_attempt_at BETWEEN now()+interval '100 seconds' AND now()+interval '121 seconds' OR client_key='k6' AND status='pending')`, shopA); n != 2 || len(telegram.calls()) != 3 {
		t.Fatalf("429: %d rows, %d calls", n, len(telegram.calls()))
	}
	due()
	if sent = telegram.calls(); len(sent) != 5 || sent[3].text != "birinchi" || sent[4].text != "ikkinchi" {
		t.Fatalf("order after 429: %+v", sent[3:])
	}

	// A call that never left is safe to repeat. Without an answer it is not.
	telegram.set(func(string) (*http.Response, error) {
		return nil, &net.OpError{Op: "dial", Err: errors.New("refused")}
	})
	compose("k7", "tarmoq")
	drain()
	if m := latest(); m.Status != "retry" || m.Error != "BOT_UNAVAILABLE" {
		t.Fatalf("dial failure %+v", m)
	}
	telegram.set(func(string) (*http.Response, error) { return nil, context.DeadlineExceeded })
	due()
	m := latest()
	if m.Status != "uncertain" || m.Error != "DELIVERY_UNCERTAIN" {
		t.Fatalf("timeout %+v", m)
	}
	telegram.set(nil)
	due()
	if len(telegram.calls()) != 5 {
		t.Fatal("an uncertain message was sent again")
	}
	again := one + "/messages/" + m.ID + "/retry"
	call("msg-owner", "POST", again, "", `{}`, 409, "DELIVERY_UNCERTAIN")
	call("msg-owner", "POST", again, "", `{"confirm_duplicate":true}`, 200, `"status":"pending"`)
	drain()
	call("msg-owner", "POST", again, "", `{"confirm_duplicate":true}`, 409, "ALREADY_SENT")

	// A process that died during a send leaves an uncertain message.
	compose("k8", "uzildi")
	exec("UPDATE tezroq.chat_messages SET status='sending',lease_until=now()-interval '1 second' WHERE client_key='k8' AND store_id=$1", shopA)
	calls := len(telegram.calls())
	drain()
	if m = latest(); m.Status != "uncertain" || len(telegram.calls()) != calls {
		t.Fatalf("old lease %+v", m)
	}

	// The buyer blocked the bot. A message from the buyer opens the chat again.
	telegram.set(func(string) (*http.Response, error) { return answerWith(403, `{"ok":false}`), nil })
	compose("k9", "blok")
	drain()
	telegram.set(nil)
	if m = latest(); m.Status != "failed" || m.Error != "BOT_BLOCKED" {
		t.Fatalf("blocked %+v", m)
	}
	call("msg-owner", "GET", one, "", "", 200, `"state":"blocked"`)
	call("msg-owner", "POST", one+"/messages", "k10", `{"text":"x"}`, 409, "CHAT_BLOCKED")
	call("msg-owner", "POST", one+"/messages/"+m.ID+"/retry", "", `{}`, 409, "CHAT_BLOCKED")
	call("msg-owner", "PATCH", one, "", `{"status":"resolved"}`, 200)
	call("msg-owner", "GET", rootA+"?status=open", "", "", 200, `"items":[]`)
	raw("9401", update(`"text":"qaytdim"`))
	call("msg-owner", "GET", rootA+"?status=open&unread=true", "", "", 200, `"text":"qaytdim"`)
	call("msg-owner", "POST", one+"/messages/"+m.ID+"/retry", "", `{}`, 200, `"status":"pending"`)
	drain()

	// A dedicated-bot assignment must remain locked during the network call.
	// A concurrent Disconnect or Connect takes this same row lock. Telegram is a mock.
	telegram.set(func(method string) (*http.Response, error) {
		if method != "sendMessage" {
			t.Errorf("unexpected Telegram method %s", method)
		}
		var id int64
		err := admin.QueryRow(ctx, "SELECT bot_id FROM tezroq.store_bots WHERE organization_id=$1 AND store_id=$2 FOR UPDATE NOWAIT", orgA, shopA).Scan(&id)
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "55P03" {
			t.Errorf("assignment was not locked during send: %v", err)
		}
		return answerWith(200, `{"ok":true,"result":{"message_id":9000}}`), nil
	})
	compose("lock-proof", "assignment lock")
	drain()
	telegram.set(nil)
	if m = latest(); m.Status != "sent" {
		t.Fatalf("locked send: %+v", m)
	}

	// In the shared bot an answer to a message goes to the store that sent it,
	// even when the buyer selected another store.
	link(orgA, shopA, "9400")
	link(orgB, shopB, "9400")
	exec("UPDATE tezroq.buyer_chats SET selected_at=now() WHERE bot_id=9400 AND telegram_id=$1 AND store_id=$2", buyer, shopB)
	raw("9400", update(`"text":"B uchun"`))
	call("msg-owner-b", "GET", rootB, "", "", 200, `"text":"B uchun"`, `"name":"Buyer msg-b"`)
	exec("UPDATE tezroq.buyer_chats SET selected_at=now() WHERE bot_id=9400 AND telegram_id=$1 AND store_id=$2", buyer, shopA)
	exec("UPDATE tezroq.buyer_chats SET selected_at=NULL WHERE bot_id=9400 AND telegram_id=$1 AND store_id=$2", buyer, shopB)
	raw("9400", update(`"text":"A uchun"`))
	compose("k11", "umumiy botdan")
	drain()
	sent = telegram.calls()
	if sent[len(sent)-1].bot != "9400" {
		t.Fatalf("the answer used another bot: %+v", sent[len(sent)-1])
	}
	exec("UPDATE tezroq.buyer_chats SET selected_at=CASE WHEN store_id=$2 THEN now() END WHERE bot_id=9400 AND telegram_id=$1", buyer, shopB)
	raw("9400", update(`"text":"javob","reply_to_message":{"message_id":`+strconv.Itoa(telegram.next)+`}`))
	quoted := latest()
	if quoted.Text != "javob" || quoted.Reply == nil {
		t.Fatalf("the reply went elsewhere: %+v", quoted)
	}
	// A quote pins the bot of the quoted message.
	call("msg-owner", "POST", one+"/messages", "k12", `{"text":"iqtibos","reply_to":"`+got.Items[0].ID+`"}`, 201)
	drain()
	if sent = telegram.calls(); sent[len(sent)-1].bot != "9401" || sent[len(sent)-1].reply != "1" {
		t.Fatalf("a quote in a wrong chat: %+v", sent[len(sent)-1])
	}
	compose("k13", "bot uzildi")
	call("msg-root", "DELETE", "platform/stores/"+shopA+"/bot", "", "", 200)
	exec("UPDATE tezroq.chat_messages SET bot_id=9401 WHERE client_key='k13' AND store_id=$1", shopA)
	drain()
	if m = latest(); m.Status != "failed" || m.Error != "BOT_DISCONNECTED" {
		t.Fatalf("without its bot %+v", m)
	}

	// The inbox finds a buyer by name and by order. It names the newest order.
	for _, q := range []string{"BUYER msg", "ali", "%23" + orderA[28:], orderA} {
		call("msg-staff", "GET", rootA+"?q="+strings.ReplaceAll(q, " ", "%20"), "", "", 200, opened.ID, `"order_id":"`+orderA+`"`)
	}
	for _, q := range []string{"yo-q", "%25", "%23" + orderB[28:]} {
		call("msg-staff", "GET", rootA+"?q="+q, "", "", 200, `"items":[]`)
	}
	call("msg-staff", "GET", rootA+"?q="+strings.Repeat("a", 101), "", "", 422, "INVALID_MESSAGE")

	// The buyer hears about a status once, and a chat never changes an order.
	inbox := func() (out struct {
		Items []struct {
			At   string                `json:"last_message_at"`
			Last struct{ Text string } `json:"last_message"`
		}
	}) {
		t.Helper()
		read(call("msg-owner", "GET", rootA, "", "", 200), &out)
		return out
	}
	notices := func() int {
		return count("SELECT count(*) FROM tezroq.chat_messages WHERE store_id=$1 AND client_key LIKE 'order-status:%'", shopA)
	}
	notify := func(status string) {
		t.Helper()
		must(pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
			if err := tenant.Scope(ctx, tx, orgA, shopA); err != nil {
				return err
			}
			return chats.OrderStatus(ctx, tx, orgA, shopA, owner, orderA, status)
		}))
	}
	if n := count("SELECT count(*) FROM tezroq.orders WHERE store_id=$1 AND status='pending'", shopA); n != 1 {
		t.Fatal("the chat changed the order")
	}
	call("msg-owner", "POST", one+"/messages", "order-status:x", `{"text":"x"}`, 422, "Idempotency-Key")
	before := inbox()
	notify("processing")
	notify("completed")
	exec("UPDATE tezroq.buyer_chats SET blocked_at=now() WHERE telegram_id=$1", buyer)
	notify("ready")
	exec("UPDATE tezroq.buyer_chats SET blocked_at=NULL WHERE telegram_id=$1", buyer)
	chats.On = false
	notify("ready")
	chats.On = true
	if notices() != 0 {
		t.Fatal("a needless notice")
	}
	calls = len(telegram.calls())
	for range 2 {
		call("msg-owner", "POST", "stores/"+shopA+"/orders/"+orderA+"/transitions", "cancel-1", `{"expected_version":1,"status":"cancelled","reason":"ichki sabab"}`, 200)
	}
	notify("cancelled")
	drain()
	if sent = telegram.calls(); notices() != 1 || len(sent) != calls+1 || !strings.Contains(sent[calls].text, "#"+orderA[28:]+" bekor qilindi") ||
		!strings.Contains(sent[calls].text, "отменён") || strings.Contains(sent[calls].text, "ichki") {
		t.Fatalf("%d notices, sent %+v", notices(), sent[calls:])
	}
	call("msg-owner", "GET", one+"/messages?limit=1", "", "", 200, `"automatic":true`, `"status":"sent"`)
	if after := inbox(); after.Items[0] != before.Items[0] {
		t.Fatalf("a notice moved the chat: %+v", after)
	}

	// Pages do not overlap, and a client gets what it missed.
	all := page("?limit=100").Items
	var walked []chatMessage
	for query := "?limit=4"; ; {
		part := page(query)
		walked = append(part.Items, walked...)
		if part.Next == nil {
			break
		}
		query = "?limit=4&cursor=" + *part.Next
	}
	if len(walked) != len(all) {
		t.Fatalf("pages hold %d of %d", len(walked), len(all))
	}
	for i := range all {
		if walked[i].ID != all[i].ID || all[i].Seq != strconv.Itoa(i+1) {
			t.Fatalf("message %d is out of order: %+v", i, all[i])
		}
	}
	missed := page("?after=" + all[len(all)-4].Seq + "&limit=2")
	if len(missed.Items) != 2 || !missed.More || missed.Items[0].ID != all[len(all)-3].ID {
		t.Fatalf("after a reconnect %+v", missed)
	}
	call("msg-owner", "GET", one+"/messages?after=1&cursor=2", "", "", 422)
	call("msg-owner", "GET", rootA+"?cursor=x", "", "", 422)

	// The outbox signals the changes, and only a member with chat.read hears them.
	exec("DELETE FROM tezroq.sessions WHERE external_id='msg-root@example.org'")
	events := chi.NewRouter()
	store.Handler{DB: p, EventInterval: 50 * time.Millisecond}.Register(events)
	server := httptest.NewServer(events)
	defer server.Close()
	defer server.CloseClientConnections()
	own, _ := openStream(t, server.URL+"/api/v1/stores/"+shopA+"/events", "msg-staff")
	deaf, _ := openStream(t, server.URL+"/api/v1/stores/"+shopA+"/events", "msg-purse")
	call("msg-owner", "PATCH", one, "", `{"status":"resolved"}`, 200)
	exec("INSERT INTO tezroq.outbox(organization_id,store_id,kind) VALUES ($1,$2,'other.v1')", orgA, shopA)
	for frames, kind := range map[<-chan frame]string{own: "chat.updated.v1", deaf: "other.v1"} {
		// The stream also looks back a few seconds.
		for {
			f, ok := next(t, frames)
			if !ok || kind == "other.v1" && strings.HasPrefix(f.event, "chat.") {
				t.Fatalf("stream got %+v want %s", f, kind)
			}
			if f.event == kind {
				break
			}
		}
	}

	// The audit log names the person and never holds the text.
	if n := count("SELECT count(*) FROM tezroq.audit_log WHERE store_id=$1 AND actor_id=$2 AND resource='chat_messages' AND action='INSERT'", shopA, owner); n == 0 {
		t.Fatal("no audit of a sent message")
	}
	if n := count("SELECT count(*) FROM tezroq.audit_log WHERE store_id=$1 AND diff::text LIKE '%alaykum%'", shopA); n != 0 {
		t.Fatal("the audit log holds a text")
	}

	// Retention deletes old messages and then their objects.
	clean := func() {
		t.Helper()
		for {
			more, err := chats.Clean(ctx)
			must(err)
			if !more {
				return
			}
		}
	}
	objects := bucket.count()
	clean()
	if bucket.count() != objects {
		t.Fatal("the cleanup deleted a used photo")
	}
	exec("UPDATE tezroq.chat_messages SET created_at=now()-interval '366 days' WHERE store_id=$1 AND seq<=3", shopA)
	clean()
	if left := page("?limit=100").Items; len(left) != len(all) || bucket.count() != objects {
		t.Fatal("unset retention deleted history")
	}
	chats.Keep = 365
	chats.On = false
	clean()
	if n := count("SELECT count(*) FROM tezroq.chat_messages WHERE store_id=$1 AND seq<=3", shopA); n != 3 || bucket.count() != objects {
		t.Fatal("disabled chats deleted history")
	}
	chats.On = true
	clean()
	if left := page("?limit=100").Items; len(left) != len(all)-3 || bucket.count() != objects-2 {
		t.Fatalf("retention left %d messages and %d objects", len(left), bucket.count())
	}
	if _, err := p.Exec(ctx, "SELECT tezroq.expire_chats(1)"); err == nil {
		t.Fatal("the API can delete recent messages")
	}
	call("msg-owner", "DELETE", one, "", "", 204)
	call("msg-owner", "GET", one, "", "", 404, "CHAT_NOT_FOUND")
	clean()
	if n := count("SELECT count(*) FROM tezroq.chat_messages WHERE store_id=$1", shopA) + count("SELECT count(*) FROM tezroq.chat_photos WHERE store_id=$1", shopA); n != 0 || bucket.count() != 0 {
		t.Fatalf("%d rows and %d objects remain", n, bucket.count())
	}
	if n := count("SELECT count(*) FROM tezroq.audit_log WHERE store_id=$1 AND actor_id=$2 AND resource='chat_conversations' AND action='DELETE'", shopA, owner); n != 1 {
		t.Fatal("no audit of the deletion")
	}
	// Row level security hides the messages of the other store.
	must(pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
		var n int
		err := tx.QueryRow(ctx, "SELECT count(*) FROM tezroq.chat_messages").Scan(&n)
		if n != 0 {
			t.Errorf("%d messages without a tenant", n)
		}
		return err
	}))
}
