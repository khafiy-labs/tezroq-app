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
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// checkChatStores uses one Telegram account in two stores of one organization.
// The account has the same user in both, as migration 070 leaves it, and a
// profile with another name in each. The second run bypasses row level
// security, so only the conditions of the queries keep the stores apart.
func checkChatStores(t *testing.T, dsn string) {
	// A notification worker claims a GLOBAL queue, not the calling fixture's
	// organization. Other regression scenarios leave legitimate due events in
	// their shared database. Keep this two-store isolation/locking test in its
	// own disposable database, rather than deleting, reprioritizing or
	// weakening those independent fixtures.
	ctx := t.Context()
	host, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal("cannot inspect disposable database: ", err)
	}
	defer host.Close(ctx)
	var due int
	if err = host.QueryRow(ctx, `SELECT count(*) FROM tezroq.buyer_notice_events WHERE handled_at IS NULL AND next_attempt_at<=clock_timestamp()`).Scan(&due); err != nil {
		t.Fatal(err)
	}
	t.Logf("global regression queue has %d prior due events; isolate the two-store worker fixture", due)
	name := fmt.Sprintf("chat_stores_%d", time.Now().UnixNano())
	if _, err = host.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate"); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, e := host.Exec(context.WithoutCancel(ctx), "DROP DATABASE "+name+" WITH (FORCE)"); e != nil {
			t.Error(e)
		}
	}()
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	u.Path, u.User = "/"+name, url.User(Migrator)
	migrate, err := Open(ctx, u.String(), Migrator, "1", 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	err = Migrate(ctx, migrate)
	migrate.Close()
	if err != nil {
		t.Fatal(err)
	}
	u.User = url.User(API)
	p, err := Open(ctx, u.String(), API, "2", 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	u.User = url.User("postgres")
	admin, err := pgxpool.New(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	t.Run("api role", func(t *testing.T) { checkTwoStores(t, p, admin, 1) })
	t.Run("without row level security", func(t *testing.T) { checkTwoStores(t, admin, admin, 2) })
}

func checkTwoStores(t *testing.T, p, admin *pgxpool.Pool, run int) {
	const buyer = "8201"
	ctx := t.Context()
	id := func(kind, n int) string { return fmt.Sprintf("%d0000000-0000-4000-8000-000000000e%d%d", kind, run, n) }
	org, owner, user, branch := id(1, 0), id(3, 0), id(3, 1), id(4, 0)
	shops, orders := [2]string{id(2, 1), id(2, 2)}, [2]string{id(5, 1), id(5, 2)}
	names, people := [2]string{fmt.Sprintf("two-%d-a", run), fmt.Sprintf("two-%d-b", run)}, [2]string{"Olim Birinchi", "Vali Ikkinchi"}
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
	email := fmt.Sprintf("two-%d@example.org", run)
	exec("INSERT INTO tezroq.users(id,email) VALUES ($1,$3),($2,NULL)", owner, user, email)
	exec("INSERT INTO tezroq.organizations(id,name) VALUES ($1,$2)", org, names[0])
	for i, shop := range shops {
		exec("INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)", org, shop, names[i])
		exec("INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Main')", org, shop, branch)
		exec("INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')", org, shop, owner)
		exec(`WITH c AS (INSERT INTO tezroq.customers(organization_id,display_name,source) VALUES ($1,$4,'telegram') RETURNING id)
 INSERT INTO tezroq.buyers(organization_id,store_id,telegram_id,user_id,customer_id) SELECT $1,$5::uuid,$2,$3::uuid,id FROM c`, org, buyer, user, people[i], shop)
		h := sha256.Sum256([]byte(orders[i]))
		exec("INSERT INTO tezroq.reservations(organization_id,store_id,id,actor_id,batch_hash,expires_at,status) VALUES ($1,$2,$3,$4,$5,now(),'confirmed')", org, shop, orders[i], user, h[:])
		exec(`INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total,branch_id)
 VALUES ($1,$2,$3,$4,$6,$5,$3,'fixture','UZS',0,$7)`, org, shop, orders[i], user, h[:], "two-"+orders[i], branch)
		exec("INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason) VALUES ($1,$2,$3,1,$4,'pending','fixture')", org, shop, orders[i], user)
		exec("INSERT INTO tezroq.buyer_chats(organization_id,store_id,bot_id,telegram_id) VALUES($1,$2,9500,$3)", org, shop, buyer)
		h = sha256.Sum256([]byte(names[i]))
		exec("INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email',$2,$3,$4)", h[:], email, org, shop)
	}
	// The other tests share the queue, the events and the buyer chats.
	defer func() {
		exec("DELETE FROM tezroq.outbox WHERE store_id IN ($1,$2)", shops[0], shops[1])
		exec("DELETE FROM tezroq.chat_conversations WHERE organization_id=$1", org)
		exec("DELETE FROM tezroq.buyer_chats WHERE organization_id=$1", org)
	}()

	transport := &chatTelegram{secrets: map[string]string{}}
	bots := &bot.Service{DB: p, Key: bot.NewKey(), Origin: platOrigin, Shared: 9500, Transport: transport}
	chats := &chat.Service{On: true, Bots: bots, Token: "9500:ccccccccccccccccccccccccccccccccccc"}
	stores := store.Handler{DB: p, Origin: platOrigin}
	router := chi.NewRouter()
	chat.Register(router, stores, chats)
	cart.Register(router, stores, chats.OrderStatus)
	payment.Register(router, stores, payment.Sandbox{})
	router.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(p, "9500", "shared-secret", bots, chats))
	send := func(shop int, method, path, key, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(context.WithoutCancel(ctx), method, "/api/v1/stores/"+shops[shop]+"/"+path, strings.NewReader(body))
		req.Header.Set("Origin", platOrigin)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key)
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: names[shop]})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	call := func(shop int, method, path, key, body string, want int) string {
		t.Helper()
		w := send(shop, method, path, key, body)
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, want, w.Body)
		}
		return w.Body.String()
	}

	// Each store sees one conversation, with its own name, text and order.
	texts := [2]string{"birinchi savol", "ikkinchi savol"}
	var ids [2]string
	for i, shop := range shops {
		exec("UPDATE tezroq.buyer_chats SET selected_at=CASE WHEN store_id=$2 THEN now() END,order_id=CASE WHEN store_id=$2 THEN $3::uuid END WHERE organization_id=$1", org, shop, orders[i])
		req := httptest.NewRequest("POST", "/api/v1/webhooks/telegram/9500", strings.NewReader(fmt.Sprintf(
			`{"update_id":%d,"message":{"message_id":%d,"text":"%s","chat":{"id":%s,"type":"private"},"from":{"id":%[4]s,"first_name":"Telegram"}}}`, run*10+i, i+1, texts[i], buyer)))
		req.Header.Set("X-Telegram-Bot-Api-Secret-Token", "shared-secret")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != 200 {
			t.Fatalf("webhook: %d %s", w.Code, w.Body)
		}
	}
	// The menu names each order once, only under its own store.
	req := httptest.NewRequest("POST", "/api/v1/webhooks/telegram/9500", strings.NewReader(fmt.Sprintf(
		`{"update_id":%d,"message":{"message_id":9,"text":"/menu","chat":{"id":%s,"type":"private"},"from":{"id":%[2]s}}}`, run*10+9, buyer)))
	req.Header.Set("X-Telegram-Bot-Api-Secret-Token", "shared-secret")
	menu := httptest.NewRecorder()
	router.ServeHTTP(menu, req)
	if n := strings.Count(menu.Body.String(), `"callback_data"`); n != 4 {
		t.Fatalf("the menu has %d places: %s", n, menu.Body)
	}
	for i := range shops {
		if n := strings.Count(menu.Body.String(), names[i]+" · buyurtma №1001"); n != 1 {
			t.Fatalf("the menu names the order of store %d %d times: %s", i, n, menu.Body)
		}
	}
	for i := range shops {
		for _, query := range []string{"", "?q=" + strings.Fields(people[i])[0], "?q=%23" + orders[i][28:], "?q=%E2%84%961001", "?q=1001"} {
			var out struct {
				Items []struct {
					ID       string
					Customer struct{ Name string }
					Order    string                `json:"order_id"`
					Last     struct{ Text string } `json:"last_message"`
				}
				Unread int `json:"unread_chats"`
			}
			body := call(i, "GET", "chats"+query, "", "", 200)
			if err := json.Unmarshal([]byte(body), &out); err != nil {
				t.Fatal(err)
			}
			if len(out.Items) != 1 || out.Items[0].Customer.Name != people[i] || out.Items[0].Last.Text != texts[i] || out.Items[0].Order != orders[i] || out.Unread != 1 {
				t.Fatalf("store %d %s: %s", i, query, body)
			}
			ids[i] = out.Items[0].ID
		}
		if body := call(i, "GET", "chats?q="+strings.Fields(people[1-i])[0], "", "", 200); !strings.Contains(body, `"items":[]`) {
			t.Fatalf("store %d finds the name of the other store: %s", i, body)
		}
	}
	for i := range shops {
		if body := call(i, "GET", "chats/"+ids[i], "", "", 200); !strings.Contains(body, people[i]) || strings.Contains(body, people[1-i]) {
			t.Fatalf("store %d: %s", i, body)
		}
		if body := call(i, "GET", "chats/"+ids[i]+"/messages", "", "", 200); !strings.Contains(body, texts[i]) || strings.Contains(body, texts[1-i]) {
			t.Fatalf("store %d: %s", i, body)
		}
		if body := call(i, "POST", "orders/"+orders[i]+"/chat", "", "", 200); !strings.Contains(body, ids[i]) {
			t.Fatalf("the order of store %d opens another chat: %s", i, body)
		}
		call(i, "GET", "chats/"+ids[1-i], "", "", 404)
		call(i, "GET", "chats/"+ids[1-i]+"/messages", "", "", 404)
		call(i, "GET", "orders/"+orders[1-i]+"/chat", "", "", 404)
	}

	notices := func(shop int) int {
		return count(`SELECT count(*) FROM tezroq.chat_messages WHERE store_id=$1 AND order_id=$2 AND conversation_id=$3 AND telegram_id=$4
 AND starts_with(client_key,'order-status:') AND starts_with(body,$5)`, shops[shop], orders[shop], ids[shop], buyer, names[shop]+"\n")
	}
	total := func() int {
		return count("SELECT count(*) FROM tezroq.chat_messages WHERE organization_id=$1 AND direction='out'", org)
	}
	const cancel = `{"expected_version":1,"status":"cancelled","reason":"sabab"}`

	// Without chats the order still changes. A repeat after the chats are on is
	// not a new change, so the buyer gets no late notice.
	chats.On = false
	call(0, "POST", "orders/"+orders[0]+"/transitions", "cancel", cancel, 200)
	if n := count("SELECT count(*) FROM tezroq.orders WHERE store_id=$1 AND status='cancelled'", shops[0]); n != 1 {
		t.Fatal("disabled chats stopped the order")
	}
	chats.On = true
	call(0, "POST", "orders/"+orders[0]+"/transitions", "cancel", cancel, 200)
	if n := total(); n != 0 {
		t.Fatalf("a repeat sent %d late notices", n)
	}

	// Parallel repeats of one request make one notice, only in its own store.
	var group sync.WaitGroup
	for range 5 {
		group.Go(func() {
			if w := send(1, "POST", "orders/"+orders[1]+"/transitions", "cancel", cancel); w.Code != 200 {
				t.Errorf("parallel transition: %d %s", w.Code, w.Body)
			}
		})
	}
	group.Wait()
	if own, all := notices(1), total(); own != 1 || all != 1 {
		t.Fatalf("%d notices, %d messages", own, all)
	}
	if n := count("SELECT count(*) FROM tezroq.order_history WHERE organization_id=$1 AND version=2", org); n != 2 {
		t.Fatalf("%d changes of two orders", n)
	}
	// A repeat does not bring back a deleted chat.
	call(1, "DELETE", "chats/"+ids[1], "", "", 204)
	call(1, "POST", "orders/"+orders[1]+"/transitions", "cancel", cancel, 200)
	if n := total(); n != 0 {
		t.Fatalf("a repeat sent %d notices after the deletion", n)
	}
	// New facts after a verified private bot connection. Two identical
	// Telegram accounts in different stores must remain separate.
	newOrders := [2]string{id(5, 3), id(5, 4)}
	for i, shop := range shops {
		o := newOrders[i]
		h := sha256.Sum256([]byte(o))
		exec("INSERT INTO tezroq.reservations(organization_id,store_id,id,actor_id,batch_hash,expires_at,status) VALUES($1,$2,$3,$4,$5,now()+interval '1 hour','confirmed')", org, shop, o, user, h[:])
		exec(`INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total,branch_id)
 VALUES($1,$2,$3,$4,$6,$5,$3,'fixture','UZS',100000,$7)`, org, shop, o, user, h[:], "notice-"+o, branch)
		exec("INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason) VALUES($1,$2,$3,1,$4,'pending','fixture')", org, shop, o, user)
	}
	// A genuine recorded cash receipt (not a checkout attempt).
	body := `{"amount_minor":"100000","currency":"UZS","method":"cash","reference":"NOTICE-CASH","confirmed":true}`
	call(0, "POST", "orders/"+newOrders[0]+"/payments", "notice-cash", body, 201)
	call(0, "POST", "orders/"+newOrders[0]+"/payments", "notice-cash", body, 201)
	if n := count("SELECT count(*) FROM tezroq.buyer_notice_events WHERE organization_id=$1", org); n != 3 {
		t.Fatalf("got %d facts; want 2 order events and one payment", n)
	}
	// Disconnect the second store before materializing; no wrong-store send.
	exec("DELETE FROM tezroq.buyer_chats WHERE organization_id=$1 AND store_id=$2", org, shops[1])
	// Hold the first due event in another transaction. The worker must
	// claim a different event rather than repeatedly inspecting the locked
	// head and falsely reporting that there is no work.
	locked, err := admin.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer locked.Rollback(ctx)
	var heldEvent string
	if err := locked.QueryRow(ctx, `SELECT id::text FROM tezroq.buyer_notice_events WHERE organization_id=$1 AND handled_at IS NULL ORDER BY next_attempt_at,created_at,id LIMIT 1 FOR UPDATE`, org).Scan(&heldEvent); err != nil {
		t.Fatal(err)
	}
	if more, err := chats.QueueNextNotice(ctx); err != nil || !more {
		t.Fatalf("queue behind locked head: %v %v", more, err)
	}
	if n := count("SELECT count(*) FROM tezroq.buyer_notice_events WHERE organization_id=$1 AND handled_at IS NOT NULL AND id<>$2", org, heldEvent); n != 1 {
		t.Fatalf("queue behind locked head processed %d other events", n)
	}
	if err := locked.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 3 {
		wg.Go(func() {
			for range 5 {
				if _, err := chats.QueueNextNotice(ctx); err != nil {
					t.Errorf("queue fact: %v", err)
					break
				}
			}
		})
	}
	wg.Wait()
	if n := count("SELECT count(*) FROM tezroq.buyer_notice_events WHERE organization_id=$1 AND outcome='queued'", org); n != 2 {
		t.Fatalf("queued %d facts", n)
	}
	if n := count("SELECT count(*) FROM tezroq.buyer_notice_events WHERE organization_id=$1 AND outcome='skipped' AND store_id=$2", org, shops[1]); n != 1 {
		t.Fatal("disconnected store event was not skipped")
	}
	if n := count("SELECT count(*) FROM tezroq.chat_messages WHERE organization_id=$1 AND direction='out' AND store_id=$2", org, shops[1]); n != 0 {
		t.Fatal("another store got an automatic message")
	}
	// Lost response is uncertain, never a read receipt or automatic replay.
	transport.set(func(string) (*http.Response, error) { return nil, context.DeadlineExceeded })
	for range 2 {
		if more, err := chats.SendNext(ctx); err != nil || !more {
			t.Fatalf("send %v %v", more, err)
		}
	}
	transport.set(nil)
	if n := count("SELECT count(*) FROM tezroq.chat_messages WHERE organization_id=$1 AND direction='out' AND status='uncertain' AND store_id=$2", org, shops[0]); n != 2 {
		t.Fatalf("want two uncertain messages, got %d", n)
	}
	if more, err := chats.SendNext(ctx); err != nil || more {
		t.Fatalf("uncertain replayed %v %v", more, err)
	}
	if n := count("SELECT count(*) FROM tezroq.orders WHERE organization_id=$1 AND id IN ($2,$3) AND status='pending'", org, newOrders[0], newOrders[1]); n != 2 {
		t.Fatal("delivery failure changed orders")
	}
	// An old offer is not a new valid action. Generate two versions in the
	// disposable fixture; only the latest real agreement may be queued.
	warehouse, quoteID, inquiryID := id(6, 1), id(7, 1), id(8, 1)
	exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name) VALUES($1,$2,$3,$4,'Fixture')`, org, shops[0], branch, warehouse)
	exec(`INSERT INTO tezroq.chat_messages(organization_id,store_id,id,conversation_id,seq,direction,bot_id,telegram_id,body,status,inquiry_key,inquiry_hash,inquiry_cart)
 SELECT $1,$2,$3,id,last_seq+1,'in',9500,$4,'fixture inquiry','received','notice-inquiry',decode(repeat('ab',32),'hex'),'[]' FROM tezroq.chat_conversations WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$4`, org, shops[0], inquiryID, buyer)
	exec(`UPDATE tezroq.chat_conversations SET last_seq=last_seq+1 WHERE organization_id=$1 AND store_id=$2 AND telegram_id=$3`, org, shops[0], buyer)
	exec(`INSERT INTO tezroq.quotes(organization_id,store_id,id,warehouse_id,contact,request,actor_id,inquiry_id,buyer_telegram) VALUES($1,$2,$3,$4,'fixture','fixture',$5,$6,$7)`, org, shops[0], quoteID, warehouse, owner, inquiryID, buyer)
	for v := 1; v <= 2; v++ {
		exec(`INSERT INTO tezroq.quote_versions(organization_id,store_id,quote_id,version,total,currency,advance_percent,valid_until,actor_id,agreement) VALUES($1,$2,$3,$4,100000,'UZS',0,now()+interval '1 hour',$5,'{}')`, org, shops[0], quoteID, v, owner)
		exec(`UPDATE tezroq.quotes SET status='quoted',version=$4 WHERE organization_id=$1 AND store_id=$2 AND id=$3`, org, shops[0], quoteID, v)
	}
	// Physical handover is a separate fact, not merely a ready status.
	exec(`UPDATE tezroq.orders SET status='ready' WHERE organization_id=$1 AND store_id=$2 AND id=$3`, org, shops[0], newOrders[0])
	exec(`INSERT INTO tezroq.pickup_fulfillments(organization_id,store_id,order_id,duration_minutes,due_at) VALUES($1,$2,$3,60,now()+interval '1 hour')`, org, shops[0], newOrders[0])
	exec(`UPDATE tezroq.pickup_fulfillments SET handed_at=now(),handed_by=$4 WHERE organization_id=$1 AND store_id=$2 AND order_id=$3`, org, shops[0], newOrders[0], owner)
	for range 3 {
		if more, err := chats.QueueNextNotice(ctx); err != nil || !more {
			t.Fatalf("materialize offer/handover: %v %v", more, err)
		}
	}
	if n := count("SELECT count(*) FROM tezroq.buyer_notice_events WHERE organization_id=$1 AND kind='offer' AND quote_version=1 AND outcome='skipped'", org); n != 1 {
		t.Fatal("stale offer queued")
	}
	if n := count("SELECT count(*) FROM tezroq.buyer_notice_events WHERE organization_id=$1 AND (kind='offer' AND quote_version=2 OR kind='handover') AND outcome='queued'", org); n != 2 {
		t.Fatal("real offer or physical handover missing")
	}
	for range 2 {
		if more, err := chats.SendNext(ctx); err != nil || !more {
			t.Fatalf("send valid events %v %v", more, err)
		}
	}
	sent := transport.calls()
	if len(sent) != 2 || !strings.Contains(sent[0].text, "narx taklifini yangiladi") || !strings.Contains(sent[1].text, "topshirildi. Xaridingiz uchun rahmat") {
		t.Fatalf("wrong notices: %+v", sent)
	}
	// Preserve durable evidence after a second scan, even if the chat is deleted.
	if more, err := chats.QueueNextNotice(ctx); err != nil || more {
		t.Fatalf("event duplicated %v %v", more, err)
	}
	// The same handover of an order without a payment says that the money is open.
	unpaid := id(5, 6)
	unpaidHash := sha256.Sum256([]byte(unpaid))
	exec(`INSERT INTO tezroq.reservations(organization_id,store_id,id,actor_id,batch_hash,expires_at,status) VALUES($1,$2,$3,$4,$5,now(),'confirmed')`, org, shops[0], unpaid, user, unpaidHash[:])
	exec(`INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total,branch_id,status) VALUES($1,$2,$3,$4,'notice-unpaid',$5,$3,'fixture','UZS',100000,$6,'ready')`, org, shops[0], unpaid, user, unpaidHash[:], branch)
	exec(`INSERT INTO tezroq.pickup_fulfillments(organization_id,store_id,order_id,duration_minutes,due_at) VALUES($1,$2,$3,60,now()+interval '1 hour')`, org, shops[0], unpaid)
	exec(`UPDATE tezroq.pickup_fulfillments SET handed_at=now(),handed_by=$4 WHERE organization_id=$1 AND store_id=$2 AND order_id=$3`, org, shops[0], unpaid, owner)
	if more, err := chats.QueueNextNotice(ctx); err != nil || !more {
		t.Fatalf("queue the unpaid handover: %v %v", more, err)
	}
	if more, err := chats.SendNext(ctx); err != nil || !more {
		t.Fatalf("send the unpaid handover: %v %v", more, err)
	}
	if sent = transport.calls(); !strings.Contains(sent[len(sent)-1].text, "topshirildi. To‘lov kutilmoqda.\nЗаказ выдан. Ожидает оплаты.") {
		t.Fatalf("wrong notice: %+v", sent[len(sent)-1])
	}
	// A failed optional write is isolated from the actual order transition.
	cancelled := id(5, 5)
	hash := sha256.Sum256([]byte(cancelled))
	exec(`INSERT INTO tezroq.reservations(organization_id,store_id,id,actor_id,batch_hash,expires_at,status) VALUES($1,$2,$3,$4,$5,now(),'confirmed')`, org, shops[0], cancelled, user, hash[:])
	exec(`INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total,branch_id) VALUES($1,$2,$3,$4,'notice-db-error',$5,$3,'fixture','UZS',0,$6)`, org, shops[0], cancelled, user, hash[:], branch)
	exec(`INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason) VALUES($1,$2,$3,1,$4,'pending','fixture')`, org, shops[0], cancelled, user)
	exec(`CREATE FUNCTION tezroq.fixture_notice_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.client_key LIKE 'order-status:%:cancelled' THEN RAISE EXCEPTION 'fixture only'; END IF; RETURN NEW; END $$`)
	exec(`CREATE TRIGGER fixture_notice_failure BEFORE INSERT ON tezroq.chat_messages FOR EACH ROW EXECUTE FUNCTION tezroq.fixture_notice_failure()`)
	call(0, "POST", "orders/"+cancelled+"/transitions", "notice-db-error", cancel, 200)
	exec(`DROP TRIGGER fixture_notice_failure ON tezroq.chat_messages`)
	exec(`DROP FUNCTION tezroq.fixture_notice_failure()`)
	if n := count("SELECT count(*) FROM tezroq.orders WHERE organization_id=$1 AND id=$2 AND status='cancelled'", org, cancelled); n != 1 {
		t.Fatal("notification failure rolled back order")
	}
	if more, err := chats.QueueNextNotice(ctx); err != nil || !more {
		t.Fatalf("obsolete created event: %v %v", more, err)
	}
	if n := count("SELECT count(*) FROM tezroq.buyer_notice_events WHERE organization_id=$1 AND order_id=$2 AND outcome='skipped'", org, cancelled); n != 1 {
		t.Fatal("obsolete created event was not skipped")
	}
}
