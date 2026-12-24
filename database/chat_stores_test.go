package database

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// checkChatStores uses one Telegram account in two stores of one organization.
// The account has the same user in both, as migration 070 leaves it, and a
// profile with another name in each. The second run bypasses row level
// security, so only the conditions of the queries keep the stores apart.
func checkChatStores(t *testing.T, p *pgxpool.Pool, url string) {
	admin, err := pgxpool.New(t.Context(), url)
	if err != nil {
		t.Fatal("cannot inspect disposable database")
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

	bots := &bot.Service{DB: p, Key: bot.NewKey(), Origin: platOrigin, Shared: 9500, Transport: &chatTelegram{secrets: map[string]string{}}}
	chats := &chat.Service{On: true, Bots: bots, Token: "9500:ccccccccccccccccccccccccccccccccccc"}
	stores := store.Handler{DB: p, Origin: platOrigin}
	router := chi.NewRouter()
	chat.Register(router, stores, chats)
	cart.Register(router, stores, chats.OrderStatus)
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
		if n := strings.Count(menu.Body.String(), names[i]+" · buyurtma #"+orders[i][28:]); n != 1 {
			t.Fatalf("the menu names the order of store %d %d times: %s", i, n, menu.Body)
		}
	}
	for i := range shops {
		for _, query := range []string{"", "?q=" + strings.Fields(people[i])[0], "?q=%23" + orders[i][28:]} {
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
}
