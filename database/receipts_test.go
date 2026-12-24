package database

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/modules/quote"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// receiptBucket keeps objects in memory and can lose a write.
type receiptBucket struct {
	mu   sync.Mutex
	data map[string][]byte
	fail bool
}

func (b *receiptBucket) Put(_ context.Context, key, _ string, data []byte) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	// The preview is the second object, so a failure leaves the first one.
	if b.fail && strings.HasSuffix(key, ".png") {
		return errors.New("storage is down")
	}
	b.data[key] = data
	return nil
}
func (b *receiptBucket) URL(_ context.Context, key string) (string, error) {
	return "https://media.test/" + key + "?signature=x", nil
}
func (b *receiptBucket) SensitiveURL(_ context.Context, key string) (string, error) {
	return "https://media.test/" + key + "?signature=x&private=1", nil
}
func (b *receiptBucket) Delete(_ context.Context, key string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.data, key)
	return nil
}
func (b *receiptBucket) count() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.data)
}

func receiptImage(shade uint8) string {
	img := image.NewRGBA(image.Rect(0, 0, 40, 60))
	for i := range 40 {
		img.Set(i, i, color.RGBA{shade, 90, 90, 255})
	}
	var out bytes.Buffer
	_ = png.Encode(&out, img)
	return out.String()
}

// checkReceipts covers the receipt of a transfer: who may send it, what it
// changes, repeats, refusals and the cleanup of lost uploads. A second owner
// has an own store, and the first buyer orders in both stores.
func checkReceipts(t *testing.T, dsn string) {
	const (
		org, shop         = "10000000-0000-4000-8000-0000000e2001", "20000000-0000-4000-8000-0000000e2001"
		branch, warehouse = "d0000000-0000-4000-8000-0000000e2001", "e0000000-0000-4000-8000-0000000e2001"
		owner             = "30000000-0000-4000-8000-0000000e2001"
		orgB, shopB       = "10000000-0000-4000-8000-0000000e2101", "20000000-0000-4000-8000-0000000e2101"
		branchB, storeB   = "d0000000-0000-4000-8000-0000000e2101", "e0000000-0000-4000-8000-0000000e2101"
		ownerB            = "30000000-0000-4000-8000-0000000e2101"
		token             = "1:test"
		history           = "shop/chek/me/orders"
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
	pool, err := Open(ctx, u.String(), API, "2", 2*time.Second)
	must(err)
	defer pool.Close()

	// member adds a user with a session in the store.
	member := func(org, shop, user, name, role string) {
		t.Helper()
		exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,$2)`, user, name+"@example.org")
		exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,$4)`, org, shop, user, role)
		h := sha256.Sum256([]byte(name))
		exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email',$2,$3,$4)`, h[:], name+"@example.org", org, shop)
	}
	// provision makes a store with one product and returns its variant.
	provision := func(org, shop, branch, warehouse, owner, slug, session string) (variant string) {
		t.Helper()
		exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,$2)`, org, slug)
		exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)`, org, shop, slug)
		exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, org, shop, branch)
		exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, org, shop, branch, warehouse)
		member(org, shop, owner, session, "owner")
		exec(`INSERT INTO tezroq.payment_methods(organization_id,store_id,method,enabled,kind,holder,account,confirmed_at,confirmed_by)
 VALUES ($1,$2,'transfer',true,'card','ALI VALIYEV','0000111122223333',now(),$3)`, org, shop, owner)
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			w, err := catalog.Open(ctx, tx, owner, org, shop)
			if err != nil {
				return err
			}
			category, err := w.Category(ctx, "Tortlar", nil)
			if err != nil {
				return err
			}
			product, err := w.Create(ctx, catalog.Product{Category: category, Name: "Tort", Unit: "pcs", Variants: []catalog.Variant{{SKU: "CHEK", Options: map[string]string{"size": "M"}}}})
			if err != nil {
				return err
			}
			if err = w.Transition(ctx, product, "published"); err != nil {
				return err
			}
			if err = tx.QueryRow(ctx, `SELECT id::text FROM tezroq.variants WHERE product_id=$1`, product).Scan(&variant); err != nil {
				return err
			}
			return inventory.Apply(ctx, tx, owner, org, shop, "chek-receipt", inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: variant, Quantity: "9"})
		}))
		exec(`UPDATE tezroq.variants SET price_minor=45000000 WHERE id=$1`, variant)
		return variant
	}
	variants := map[string]string{
		"chek":   provision(org, shop, branch, warehouse, owner, "chek", "chek-owner"),
		"chek-b": provision(orgB, shopB, branchB, storeB, ownerB, "chek-b", "chek-owner-b"),
	}

	router := chi.NewRouter()
	service := login.Service{DB: pool, Origin: origin, Buyer: func(raw string, now time.Time) (login.Account, []byte) { return integrations.Telegram(token, raw, now) }}
	service.Register(router)
	bucket := &receiptBucket{data: map[string][]byte{}}
	stores := store.Handler{DB: pool, Origin: origin, Media: bucket}
	stores.Register(router)
	cart.Register(router, stores)
	payment.Register(router, stores, payment.Sandbox{})
	quote.Register(router, stores)
	bots := &bot.Service{DB: pool, Key: bot.NewKey(), Origin: origin, Shared: 9600, Transport: &chatTelegram{secrets: map[string]string{}}}
	chat.Register(router, stores, &chat.Service{On: true, Bots: bots, Token: "9600:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"})
	type caller struct{ cookie, telegram string }
	send := func(c caller, method, path, key, typ, from, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", typ)
		r.Header.Set("Origin", from)
		r.Header.Set("Idempotency-Key", key)
		r.Header.Set("X-Telegram-User", c.telegram)
		r.AddCookie(&http.Cookie{Name: "__Host-session", Value: c.cookie})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	check := func(w *httptest.ResponseRecorder, status int, contains ...string) map[string]any {
		t.Helper()
		if w.Code != status {
			t.Fatalf("got %d want %d: %s", w.Code, status, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("missing %s in %s", part, w.Body)
			}
		}
		out := map[string]any{}
		must(json.Unmarshal(w.Body.Bytes(), &out))
		return out
	}
	call := func(c caller, method, path, key, body string, status int, contains ...string) map[string]any {
		t.Helper()
		return check(send(c, method, path, key, "application/json", origin, body), status, contains...)
	}
	upload := func(c caller, path, body string) *httptest.ResponseRecorder {
		return send(c, "POST", path, "", "image/png", origin, body)
	}
	enter := func(telegram string) caller {
		t.Helper()
		body, err := json.Marshal(map[string]string{"initData": signedInitData(token, telegram)})
		must(err)
		w := send(caller{}, "POST", "auth/telegram", "", "application/json", origin, string(body))
		if w.Code != 204 {
			t.Fatalf("Mini App login %d", w.Code)
		}
		return caller{w.Result().Cookies()[0].Value, telegram}
	}
	first, second, seller := enter("7201"), enter("7202"), caller{cookie: "chek-owner"}
	shops := map[string]string{"chek": shop, "chek-b": shopB}
	placeIn := func(slug string, c caller, key, method string) string {
		t.Helper()
		body := func(revision string) string {
			return `{"lines":[{"variant_id":"` + variants[slug] + `","quantity":"1"}],"name":"Ali","phone":"901112233"` + options(shops[slug], method, "pickup") + `,"pricing_revision":"` + revision + `"}`
		}
		revision := call(c, "POST", "shop/"+slug+"/checkout/preview", "", body(""), 200)["pricing_revision"].(string)
		return call(c, "POST", "shop/"+slug+"/checkout", key, body(revision), 201)["order_id"].(string)
	}
	place := func(c caller, key, method string) string { t.Helper(); return placeIn("chek", c, key, method) }
	start := func(c caller, order, key string, status int) string {
		t.Helper()
		return call(c, "POST", history+"/"+order+"/payment-attempts", key, "{}", status)["attempt_id"].(string)
	}
	receipt := func(order, attempt string) string {
		return history + "/" + order + "/payment-attempts/" + attempt + "/receipt"
	}
	rows := func(where string) (n int) {
		t.Helper()
		must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.media WHERE store_id=$1 AND `+where, shop).Scan(&n))
		return n
	}

	order, foreign := place(first, "one", "transfer"), place(second, "two", "transfer")
	attempt, other := start(first, order, "a", 201), start(second, foreign, "b", 201)
	path, good := receipt(order, attempt), receiptImage(10)

	// Only the buyer of this order and attempt can send a receipt or see one.
	check(upload(second, path, good), 404)
	check(upload(first, receipt(order, other), good), 404)
	check(upload(first, receipt(foreign, other), good), 404)
	check(upload(first, receipt(foreign, attempt), good), 404)
	check(upload(first, receipt(order, "none"), good), 404)
	check(upload(seller, path, good), 401)
	check(upload(caller{}, path, good), 401)
	check(send(first, "POST", path, "", "image/png", "https://evil.test", good), 403, "INVALID_ORIGIN")
	call(first, "GET", path, "", "", 404)

	// The server looks at the bytes, not at the declared type.
	for name, bad := range map[string][2]string{
		"text":      {"image/png", "<script>alert(1)</script>"},
		"empty":     {"image/png", ""},
		"cut":       {"image/png", good[:len(good)/2]},
		"wrong":     {"image/jpeg", good},
		"svg":       {"image/svg+xml", "<svg xmlns='http://www.w3.org/2000/svg'/>"},
		"no image":  {"application/pdf", "%PDF-1.7"},
		"too large": {"image/png", good + strings.Repeat("\x00", 10<<20)},
	} {
		w := send(first, "POST", path, "", bad[0], origin, bad[1])
		if w.Code != 422 || !strings.Contains(w.Body.String(), "INVALID_IMAGE") {
			t.Fatalf("%s: %d %s", name, w.Code, w.Body)
		}
	}
	if rows("true") != 0 || bucket.count() != 0 {
		t.Fatal("a refused image is stored")
	}

	// A failed storage leaves an expired reservation, and the cleanup removes its object.
	bucket.fail = true
	check(upload(first, path, good), 503, "MEDIA_UNAVAILABLE")
	bucket.fail = false
	if rows("expires_at<=now()") != 1 || bucket.count() != 1 {
		t.Fatal("the failed upload does not wait for the cleanup")
	}
	must(stores.Cleanup(ctx))
	if rows("true") != 0 || bucket.count() != 0 {
		t.Fatal("the failed upload is still stored")
	}
	call(first, "GET", history+"/"+order, "", "", 200, `"status":"unpaid"`, `"status":"open"`)

	// Two taps at once store one receipt.
	replies := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { replies <- upload(first, path, good) }()
	}
	made := 0
	for range 2 {
		w := <-replies
		switch {
		case w.Code == 201:
			made++
		case w.Code != 200:
			t.Fatalf("parallel upload %d %s", w.Code, w.Body)
		}
		if !strings.Contains(w.Body.String(), attempt) || !strings.Contains(w.Body.String(), `"status":"pending_review"`) || !strings.Contains(w.Body.String(), `"amount_minor":"45000000"`) {
			t.Fatal("parallel upload: " + w.Body.String())
		}
	}
	if made != 1 || rows("expires_at IS NULL") != 1 {
		t.Fatalf("%d receipts created", made)
	}
	for range 2 {
		must(stores.Cleanup(ctx))
	}
	if rows("true") != 1 || bucket.count() != 2 {
		t.Fatal("the cleanup must keep only the sent receipt")
	}
	// A repeat after a lost answer finds the same attempt. Another image cannot replace it.
	check(upload(first, path, good), 200, attempt)
	check(upload(first, path, receiptImage(200)), 409, "RECEIPT_ALREADY_SENT")
	if start(first, order, "again", 200) != attempt || rows("true") != 1 {
		t.Fatal("a repeat made something new")
	}

	// The receipt shows in the order and in the list, but it is not money.
	state := call(first, "GET", history+"/"+order, "", "", 200, `"status":"pending_review"`, `"paid_minor":"0"`, `"due_minor":"45000000"`)
	if state["status"] != "pending" || state["payment"].(map[string]any)["attempt"].(map[string]any)["submitted_at"] == nil {
		t.Fatalf("order after the receipt: %v", state)
	}
	call(first, "GET", history, "", "", 200, `"payment":{"method":"transfer","status":"pending_review"`)
	sellerOrder := "stores/" + shop + "/orders/" + order
	call(seller, "POST", sellerOrder+"/payments", "pending-manual", `{"amount_minor":"1000000","currency":"UZS","method":"bank","reference":"manual-pending","confirmed":true}`, 409)
	call(seller, "POST", sellerOrder+"/transitions", "early", `{"expected_version":1,"status":"confirmed","reason":"ok"}`, 409)
	var receipts int
	must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.payments WHERE store_id=$1`, shop).Scan(&receipts))
	if receipts != 0 {
		t.Fatal("a receipt recorded money")
	}

	// Private links only for the buyer.
	call(first, "GET", path, "", "", 200, "https://media.test/"+org+"/"+shop+"/", "signature=", "private=1")
	call(second, "GET", path, "", "", 404)
	call(seller, "GET", path, "", "", 401)

	// A refusal shows its reason and lets the buyer send a new attempt.
	reviewPath := "stores/" + shop + "/payment-receipts"
	call(first, "GET", reviewPath, "", "", 401)
	const viewerID = "30000000-0000-4000-8000-0000000e2003"
	member(org, shop, viewerID, "chek-viewer", "seller")
	viewer := caller{cookie: "chek-viewer"}
	call(viewer, "GET", reviewPath, "", "", 403)
	call(viewer, "GET", reviewPath+"/"+attempt+"/image", "", "", 403)
	call(viewer, "POST", reviewPath+"/"+attempt+"/review", "", `{"decision":"rejected","reason":"no"}`, 403)
	call(seller, "GET", "stores/20000000-0000-4000-8000-000000000001/payment-receipts", "", "", 404)

	call(seller, "GET", reviewPath, "", "", 200, attempt, `"pending":1`)
	call(first, "GET", reviewPath+"/"+attempt+"/image", "", "", 401)
	call(seller, "GET", reviewPath+"/"+attempt+"/image", "", "", 200, "private=1")
	if w := send(seller, "GET", reviewPath+"/"+attempt+"/image", "", "application/json", origin, ""); w.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatal("seller's receipt is cacheable")
	}
	reject := `{"decision":"rejected","reason":"Summa mos emas","no_money_confirmed":true}`
	call(seller, "POST", reviewPath+"/"+attempt+"/review", "", "{}", 422)
	call(seller, "POST", reviewPath+"/"+attempt+"/review", "", reject, 200, `"status":"rejected"`)
	call(seller, "POST", reviewPath+"/"+attempt+"/review", "", reject, 200, `"status":"rejected"`)
	call(seller, "POST", reviewPath+"/"+attempt+"/review", "", `{"decision":"accepted","reference":"ABC"}`, 409)
	call(seller, "GET", reviewPath, "", "", 200, `"pending":0`)
	call(first, "GET", history+"/"+order, "", "", 200, `"status":"rejected"`, `"reason":"Summa mos emas"`)
	check(upload(first, path, good), 409, "ATTEMPT_CLOSED")
	next := start(first, order, "second", 201)
	// Another payment changed the amount, so the buyer must see the new one first.
	call(seller, "POST", sellerOrder+"/payments", "part", `{"amount_minor":"20000000","currency":"UZS","method":"bank","reference":"part","confirmed":true}`, 201)
	check(upload(first, receipt(order, next), good), 409, "AMOUNT_CHANGED")
	rest := start(first, order, "third", 201)
	check(upload(first, receipt(order, rest), good), 201, `"amount_minor":"25000000"`)
	check(upload(first, receipt(order, next), good), 409, "ATTEMPT_CLOSED")
	// Both operators race to accept the same bank transaction. Only one ledger
	// payment and one immutable review survive; retry returns the same decision.
	const owner2 = "30000000-0000-4000-8000-0000000e2002"
	member(org, shop, owner2, "chek-owner-2", "owner")
	seller2 := caller{cookie: "chek-owner-2"}
	exec(`UPDATE tezroq.reservations SET expires_at=now()-interval '1 minute' WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, order)
	accept := `{"decision":"accepted","reference":"BANK-2026"}`
	// Reusing another known bank reference is refused even in different case.
	call(seller, "POST", reviewPath+"/"+rest+"/review", "", `{"decision":"accepted","reference":"Part"}`, 409)
	for _, operator := range []caller{seller, seller2} {
		go func() {
			replies <- send(operator, "POST", reviewPath+"/"+rest+"/review", "", "application/json", origin, accept)
		}()
	}
	var paidID string
	for range 2 {
		response := check(<-replies, 200, `"status":"accepted"`, `"stock_review":true`)
		id := response["payment_id"].(string)
		if paidID != "" && paidID != id {
			t.Fatal("duplicate payment")
		}
		paidID = id
	}
	var exact bool
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.receipt_reviews WHERE attempt_id=$1 AND decision='accepted')=1 AND
     (SELECT count(*) FROM tezroq.payments WHERE order_id=$2)=2 AND
     (SELECT status='pending' AND stock_review_at IS NOT NULL FROM tezroq.orders WHERE id=$2)`, rest, order).Scan(&exact))
	if !exact {
		t.Fatal("wrong review, receipt or stock state")
	}
	call(first, "GET", history+"/"+order, "", "", 200, `"paid_minor":"45000000"`, `"status":"paid"`)
	// A confirmed image cannot credit another attempt, even with a fresh reference.
	check(upload(second, receipt(foreign, other), good), 201)
	call(seller, "POST", reviewPath+"/"+other+"/review", "", `{"decision":"accepted","reference":"BANK-OTHER"}`, 409)
	call(seller, "POST", reviewPath+"/"+other+"/review", "", `{"decision":"rejected","reason":"Takroriy chek"}`, 200)
	call(seller, "GET", reviewPath, "", "", 200, `"pending":0`)

	// A cancelled order takes no receipt, and a cash order has no attempt.
	call(second, "POST", history+"/"+place(second, "cash", "cash")+"/payment-attempts", "cash", "{}", 409, "PAYMENT_METHOD_UNAVAILABLE")
	call(seller, "POST", "stores/"+shop+"/orders/"+foreign+"/transitions", "stop", `{"expected_version":2,"status":"cancelled","reason":"yo‘q"}`, 200)
	check(upload(second, receipt(foreign, other), good), 409, "ATTEMPT_CLOSED")

	// The API role cannot change the original amount or rewrite immutable review evidence.
	for _, sql := range []string{`UPDATE tezroq.receipt_reviews SET reason='x'`, `UPDATE tezroq.payment_attempts SET amount_minor=1`} {
		var refused *pgconn.PgError
		if _, err = pool.Exec(ctx, sql); !errors.As(err, &refused) || refused.Code != "42501" {
			t.Fatalf("%s: %v", sql, err)
		}
	}

	// A24: the first buyer is a customer of both stores. Each store and each
	// buyer reads only the own order, receipt, quote and chat.
	sellerB := caller{cookie: "chek-owner-b"}
	exec(`UPDATE tezroq.orders SET recipient_phone='+998901112233' WHERE id=$1`, order)
	exec(`UPDATE tezroq.order_history SET address='Mavzu 7',location='{"lat":41.285679,"lng":69.203456,"source":"manual","confirmed_at":"2026-01-01T00:00:00Z"}' WHERE order_id=$1`, order)
	storeA, storeRootB := "stores/"+shop+"/", "stores/"+shopB+"/"
	// Earlier quote remains readable after switching to direct consultation.
	call(seller, "POST", storeA+"quotes", "", `{"warehouse_id":"`+warehouse+`","contact":"+998901112299","request":"Uch qavatli tort"}`, 409, "OFFERS_CLOSED")
	var quoted string
	must(admin.QueryRow(ctx, `INSERT INTO tezroq.quotes(organization_id,store_id,warehouse_id,contact,request,actor_id) VALUES($1,$2,$3,'+998901112299','Uch qavatli tort',$4) RETURNING id::text`, org, shop, warehouse, owner).Scan(&quoted))
	var talk string
	must(admin.QueryRow(ctx, `INSERT INTO tezroq.chat_conversations(organization_id,store_id,telegram_id,telegram_name) VALUES ($1,$2,'7201','Ali Suhbat') RETURNING id::text`, org, shop).Scan(&talk))
	orderB := placeIn("chek-b", first, "one", "transfer")
	historyB := "shop/chek-b/me/orders"
	attemptB := call(first, "POST", historyB+"/"+orderB+"/payment-attempts", "a", "{}", 201)["attempt_id"].(string)
	fileB := historyB + "/" + orderB + "/payment-attempts/" + attemptB + "/receipt"
	check(upload(first, fileB, receiptImage(77)), 201)
	call(first, "GET", fileB, "", "", 200, "/"+orgB+"/"+shopB+"/")
	hidden := func(c caller, method, path string, status int) {
		t.Helper()
		w := send(c, method, path, "a24", "application/json", origin, "{}")
		if w.Code != status {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, status, w.Body)
		}
		for _, secret := range []string{"9011122", "Ali", "Mavzu", "41.28", "69.20", "tort", "media.test"} {
			if strings.Contains(w.Body.String(), secret) {
				t.Fatalf("%s %s shows %s", method, path, secret)
			}
		}
	}
	for _, path := range []string{historyB + "/" + order, history + "/" + orderB} {
		hidden(first, "GET", path, 404)
		hidden(first, "POST", path+"/payment-attempts", 404)
		for _, id := range []string{rest, attemptB} {
			hidden(first, "GET", path+"/payment-attempts/"+id+"/receipt", 404)
			check(upload(first, path+"/payment-attempts/"+id+"/receipt", good), 404)
		}
	}
	hidden(second, "GET", historyB+"/"+orderB, 404)
	hidden(second, "GET", fileB, 404)
	if body := send(first, "GET", historyB, "", "", origin, "").Body.String(); !strings.Contains(body, orderB) || strings.Contains(body, order) {
		t.Fatalf("orders of the second store: %s", body)
	}
	call(seller, "GET", storeA+"orders/"+order, "", "", 200, "Mavzu 7", "41.285679")
	for _, path := range []string{"orders/" + order, "payment-receipts/" + rest + "/image", "quotes/" + quoted, "chats/" + talk, "chats/" + talk + "/messages", "orders/" + order + "/chat"} {
		call(seller, "GET", storeA+path, "", "", 200)
		hidden(sellerB, "GET", storeRootB+path, 404)
		hidden(sellerB, "GET", storeA+path, 404)
		// These routes are for members only. The buyer has no session for them.
		hidden(first, "GET", storeA+path, 401)
	}

	// A28: a refused money action changes no money and leaves an audit row
	// with fixed codes only.
	money := func(shop string) (state string) {
		t.Helper()
		must(admin.QueryRow(ctx, `SELECT concat_ws('/',
 (SELECT concat(count(*),':',sum(amount_minor)) FROM tezroq.payments WHERE store_id=$1),
 (SELECT concat(count(*),':',sum(amount_minor),':',count(cancelled_at)) FROM tezroq.refund_holds WHERE store_id=$1),
 (SELECT concat(count(*),':',sum(amount_minor)) FROM tezroq.disbursements WHERE store_id=$1),
 (SELECT count(*) FROM tezroq.receipt_reviews WHERE store_id=$1),
 (SELECT string_agg(concat(id,status),',' ORDER BY id) FROM tezroq.payment_attempts WHERE store_id=$1))`, shop).Scan(&state))
		return state
	}
	refusals := func(shop, user string) (list string) {
		t.Helper()
		must(admin.QueryRow(ctx, `SELECT coalesce(string_agg(concat(diff->>'operation',' ',diff->>'reason'),',' ORDER BY created_at),'')
 FROM tezroq.audit_log WHERE resource='payment_refusal' AND store_id=$1 AND actor_id=$2`, shop, user).Scan(&list))
		return list
	}
	const financeID = "30000000-0000-4000-8000-0000000e2004"
	member(org, shop, financeID, "chek-finance", "finance")
	finance := caller{cookie: "chek-finance"}
	pay := `{"amount_minor":"100","currency":"UZS","method":"bank","reference":"SECRET-REF","confirmed":true}`
	refund := `{"amount_minor":"1000000","currency":"UZS","reason":"Ali +998901112233"}`
	refunds := storeA + "payments/" + paidID + "/refunds"
	call(finance, "POST", refunds, "held", refund, 201)
	before, beforeB := money(shop), money(shopB)
	call(viewer, "POST", sellerOrder+"/payments", "v1", pay, 403, "FORBIDDEN")
	call(viewer, "POST", refunds, "v2", refund, 403)
	call(viewer, "POST", refunds+"/confirm", "v3", refund, 403)
	call(viewer, "POST", refunds+"/cancel", "v4", refund, 403)
	call(viewer, "POST", storeA+"expenses", "v5", `{"branch_id":"`+branch+`","register":"cash","currency":"UZS","amount_minor":"5","reason":"Ali +998901112233"}`, 403)
	call(viewer, "POST", reviewPath+"/"+rest+"/review", "", accept, 403)
	call(viewer, "POST", storeA+"journal/none/reversals", "v6", `{"reason":"x"}`, 422)
	// Neither a page of another origin nor a missing session writes a row.
	check(send(viewer, "POST", refunds, "v7", "application/json", "https://evil.test", refund), 403, "INVALID_ORIGIN")
	call(caller{}, "POST", refunds, "v8", refund, 401)
	if got := refusals(shop, viewerID); got != "receipt_review FORBIDDEN,payment FORBIDDEN,refund_hold FORBIDDEN,refund FORBIDDEN,refund_cancel FORBIDDEN,expense FORBIDDEN,receipt_review FORBIDDEN" {
		t.Fatal("audit of the seller: " + got)
	}
	// The own permission of an owner gives nothing in the store of another owner.
	call(sellerB, "POST", refunds, "b1", refund, 404)
	call(sellerB, "POST", storeRootB+"payments/"+paidID+"/refunds", "b2", refund, 404)
	call(sellerB, "POST", storeRootB+"orders/"+order+"/payments", "b3", pay, 404)
	call(sellerB, "POST", storeRootB+"payment-receipts/"+rest+"/review", "", accept, 404)
	if got, foreign := refusals(shopB, ownerB), refusals(shop, ownerB); foreign != "" || got != "refund_hold NOT_FOUND,refund_hold NOT_FOUND,payment NOT_FOUND,receipt_review NOT_FOUND" {
		t.Fatalf("audit of the second owner: %s, in the foreign store: %s", got, foreign)
	}
	// The next action after a revocation is refused, also with an open hold.
	exec(`UPDATE tezroq.memberships SET role='seller' WHERE user_id=$1`, financeID)
	call(finance, "POST", refunds+"/confirm", "held", refund, 403)
	exec(`UPDATE tezroq.memberships SET blocked_at=now() WHERE user_id=$1`, financeID)
	call(finance, "POST", refunds+"/confirm", "held", refund, 404)
	hidden(finance, "GET", reviewPath, 404)
	if got := refusals(shop, financeID); got != "refund FORBIDDEN,refund NOT_FOUND" {
		t.Fatal("audit after the revocation: " + got)
	}
	exec(`UPDATE tezroq.stores SET suspended_at=now(),suspended_reason='sinov' WHERE id=$1`, shop)
	call(seller, "POST", refunds, "frozen", refund, 403, "STORE_SUSPENDED")
	exec(`UPDATE tezroq.stores SET suspended_at=NULL,suspended_reason=NULL WHERE id=$1`, shop)
	if got := refusals(shop, owner); !strings.HasSuffix(got, "refund_hold STORE_SUSPENDED") {
		t.Fatal("audit of the suspension: " + got)
	}
	if after, afterB := money(shop), money(shopB); after != before || afterB != beforeB {
		t.Fatalf("money after the refusals: %s and %s, before: %s and %s", after, afterB, before, beforeB)
	}
	var clean bool
	must(admin.QueryRow(ctx, `SELECT bool_and(action='INSERT' AND request_id<>'' AND diff-ARRAY['operation','reason']='{}' AND diff->>'reason' ~ '^[A-Z_]+$')
 AND bool_or(resource_id=$2) FROM tezroq.audit_log WHERE resource='payment_refusal' AND store_id=$1`, shop, paidID).Scan(&clean))
	if !clean {
		t.Fatal("a refusal has more than its codes, or does not name the payment")
	}
	var refused *pgconn.PgError
	if _, err = pool.Exec(ctx, `SELECT tezroq.audit_refusal('refund','Ali +998901112233',$1)`, paidID); !errors.As(err, &refused) || refused.Code != "22023" {
		t.Fatalf("free text in a refusal: %v", err)
	}

	// The contact of a quote needs customer.read, as in the order.
	exec(`UPDATE tezroq.memberships SET role='warehouse' WHERE user_id=$1`, viewerID)
	exec(`INSERT INTO tezroq.member_scopes(organization_id,store_id,user_id,branch_id) VALUES ($1,$2,$3,$4)`, org, shop, viewerID, branch)
	if body := send(viewer, "GET", storeA+"quotes/"+quoted, "", "", origin, "").Body.String(); !strings.Contains(body, `"contact":""`) || strings.Contains(body, "9011122") {
		t.Fatalf("quote for the warehouse: %s", body)
	}
	call(seller, "GET", storeA+"quotes/"+quoted, "", "", 200, "+998901112299")
	// B21 D06 and D07: new ordinary transfer requirements use the immutable
	// default 15m and first proof uses immutable 24h. Only synthetic time is
	// advanced; actual API upload/review, worker sweep and row locks are used.
	fresh := enter("7203")
	expired := place(fresh, "d06-transfer", "transfer")
	expAttempt := start(fresh, expired, "d06-attempt", 201)
	var duration bool
	must(admin.QueryRow(ctx, `SELECT abs(extract(epoch FROM o.hold_expires_at-h.created_at)-900)<30 FROM tezroq.orders o JOIN tezroq.order_history h ON h.order_id=o.id AND h.version=1 WHERE o.id=$1`, expired).Scan(&duration))
	if !duration {
		t.Fatal("D06 original transfer deadline is not 15 minutes")
	}
	exec(`UPDATE tezroq.reservations SET expires_at=now()-interval '1 second' WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, expired)
	call(fresh, "GET", history+"/"+expired, "", "", 200, `"payment_expired":true`)
	check(upload(fresh, receipt(expired, expAttempt), receiptImage(111)), 409, "ATTEMPT_CLOSED")
	call(fresh, "POST", history+"/"+expired+"/payment-attempts", "d06-second", "{}", 409)
	wu := *u
	wu.User = url.User(Worker)
	wp, err := Open(ctx, wu.String(), Worker, "2", 5*time.Second)
	must(err)
	defer wp.Close()
	if _, err = wp.Exec(ctx, `SELECT receipt_hash,amount_minor FROM tezroq.payment_attempts LIMIT 1`); err == nil {
		t.Fatal("receipt sweep worker can read private proof or amount")
	} else {
		var denied *pgconn.PgError
		if !errors.As(err, &denied) || denied.Code != "42501" {
			t.Fatal(err)
		}
	}
	for range 2 {
		must(inventory.Sweep(ctx, wp))
	}
	var once bool
	must(admin.QueryRow(ctx, `SELECT o.status='cancelled' AND r.status='released'
 AND (SELECT status='cancelled' FROM tezroq.payment_attempts WHERE id=$2)
 AND (SELECT count(*) FROM tezroq.payments WHERE order_id=o.id)=0
 AND (SELECT count(*) FROM tezroq.order_history WHERE order_id=o.id AND reason='system_transfer_hold_expired')=1
 AND (SELECT count(*) FROM tezroq.stock_movements m JOIN tezroq.reservation_items ri ON m.request_key='expiry/'||ri.movement_id::text AND (m.organization_id,m.store_id)=(ri.organization_id,ri.store_id) WHERE ri.reservation_id=r.id AND m.kind='release')=1
 FROM tezroq.orders o JOIN tezroq.reservations r ON r.id=o.reservation_id WHERE o.id=$1`, expired, expAttempt).Scan(&once))
	if !once {
		t.Fatal("D06 expiry did not cancel/release exactly once")
	}

	protected := place(fresh, "d07-transfer", "transfer")
	proofAttempt := start(fresh, protected, "d07-attempt", 201)
	proofPath := receipt(protected, proofAttempt)
	exec(`UPDATE tezroq.reservations SET expires_at=now()+interval '1 minute' WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, protected)
	check(upload(fresh, proofPath, receiptImage(112)), 201, `"review_due_at":`, `"status":"pending_review"`)
	var submitted, due time.Time
	must(admin.QueryRow(ctx, `SELECT submitted_at,review_due_at FROM tezroq.payment_attempts WHERE id=$1`, proofAttempt).Scan(&submitted, &due))
	if due.Sub(submitted) != 24*time.Hour {
		t.Fatal("D07 review deadline not 24h")
	}
	exec(`UPDATE tezroq.reservations SET expires_at=now()-interval '1 second' WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, protected)
	check(upload(fresh, proofPath, receiptImage(112)), 200, `"review_due_at":`)
	var again time.Time
	must(admin.QueryRow(ctx, `SELECT review_due_at FROM tezroq.payment_attempts WHERE id=$1`, proofAttempt).Scan(&again))
	if !again.Equal(due) {
		t.Fatal("D07 replay moved review deadline")
	}
	must(inventory.Sweep(ctx, wp))
	must(admin.QueryRow(ctx, `SELECT o.status='pending' AND r.status='active' FROM tezroq.orders o JOIN tezroq.reservations r ON r.id=o.reservation_id WHERE o.id=$1`, protected).Scan(&once))
	if !once {
		t.Fatal("D07 evidence failed to protect reservation")
	}
	exec(`UPDATE tezroq.payment_attempts SET submitted_at=now()-interval '25 hours',review_due_at=now()-interval '1 hour' WHERE id=$1`, proofAttempt)
	must(payment.SweepReceiptReviews(ctx, wp))
	var escalation time.Time
	must(admin.QueryRow(ctx, `SELECT review_overdue_at FROM tezroq.payment_attempts WHERE id=$1`, proofAttempt).Scan(&escalation))
	must(payment.SweepReceiptReviews(ctx, wp))
	must(inventory.Sweep(ctx, wp))
	must(admin.QueryRow(ctx, `SELECT review_overdue_at FROM tezroq.payment_attempts WHERE id=$1`, proofAttempt).Scan(&again))
	if !again.Equal(escalation) {
		t.Fatal("D07 escalation replay changed evidence")
	}
	call(seller, "GET", reviewPath, "", "", 200, proofAttempt, `"review_overdue_at":`)
	call(fresh, "GET", history+"/"+protected, "", "", 200, `"status":"pending_review"`, `"review_overdue_at":`, `"paid_minor":"0"`)
	for _, operator := range []caller{seller, seller2} {
		go func() {
			replies <- send(operator, "POST", reviewPath+"/"+proofAttempt+"/review", "", "application/json", origin, `{"decision":"accepted","reference":"D07-BANK"}`)
		}()
	}
	var acceptedID string
	for range 2 {
		out := check(<-replies, 200, `"status":"accepted"`)
		id := out["payment_id"].(string)
		if acceptedID != "" && acceptedID != id {
			t.Fatal("A10 duplicate payment")
		}
		acceptedID = id
	}
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.payments WHERE order_id=$1)=1 AND (SELECT count(*) FROM tezroq.receipt_reviews WHERE attempt_id=$2)=1 AND (SELECT status='active' FROM tezroq.reservations WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1))`, protected, proofAttempt).Scan(&once))
	if !once {
		t.Fatal("A09/A10/D07 evidence and stock do not match")
	}

	// D23: at most one automatic one-hour grant; an expired original timer
	// must not release the newly extended hold. A second rejection is gated.
	retryBuyer := enter("7204")
	retryOrder := place(retryBuyer, "d23-expired", "transfer")
	var originalTransferDeadline time.Time
	must(admin.QueryRow(ctx, `SELECT hold_expires_at FROM tezroq.orders WHERE id=$1`, retryOrder).Scan(&originalTransferDeadline))
	r1 := start(retryBuyer, retryOrder, "d23-first", 201)
	check(upload(retryBuyer, receipt(retryOrder, r1), receiptImage(121)), 201)
	exec(`UPDATE tezroq.reservations SET expires_at=now()-interval '1 minute' WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, retryOrder)
	noMoney := `{"decision":"rejected","reason":"Bankda tushum yo‘q","no_money_confirmed":true}`
	call(seller, "POST", reviewPath+"/"+r1+"/review", "", noMoney, 200, `"retry_until":`)
	var grantedAt, retryUntil time.Time
	must(admin.QueryRow(ctx, `SELECT rv.reviewed_at,g.deadline FROM tezroq.receipt_reviews rv JOIN tezroq.transfer_retry_grants g ON (g.organization_id,g.store_id,g.attempt_id)=(rv.organization_id,rv.store_id,rv.attempt_id) WHERE rv.attempt_id=$1 AND g.automatic`, r1).Scan(&grantedAt, &retryUntil))
	if retryUntil.Sub(grantedAt) != time.Hour {
		t.Fatal("D23 first automatic retry is not exactly one hour from rejection")
	}
	call(seller, "POST", reviewPath+"/"+r1+"/review", "", noMoney, 200, `"retry_until":`)
	must(admin.QueryRow(ctx, `SELECT expires_at FROM tezroq.reservations WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, retryOrder).Scan(&again))
	if !again.Equal(retryUntil) {
		t.Fatal("D23 repeating rejection moved deadline")
	}
	for range 2 {
		must(inventory.Sweep(ctx, wp))
	}
	must(admin.QueryRow(ctx, `SELECT status='active' FROM tezroq.reservations WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, retryOrder).Scan(&once))
	if !once {
		t.Fatal("D23 stale original timer released protected stock")
	}
	r2 := start(retryBuyer, retryOrder, "d23-second", 201)
	check(upload(retryBuyer, receipt(retryOrder, r2), receiptImage(122)), 201)
	call(seller, "POST", reviewPath+"/"+r2+"/review", "", noMoney, 200)
	call(retryBuyer, "GET", history+"/"+retryOrder, "", "", 200, `"retry_blocked":true`)
	call(retryBuyer, "POST", history+"/"+retryOrder+"/payment-attempts", "d23-third-blocked", "{}", 409)
	var autoCount int
	must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.transfer_retry_grants WHERE order_id=$1 AND automatic`, retryOrder).Scan(&autoCount))
	if autoCount != 1 {
		t.Fatal("D23 automatic retry more than once")
	}
	sellerRetry := "stores/" + shop + "/orders/" + retryOrder
	var version int
	must(admin.QueryRow(ctx, `SELECT max(version) FROM tezroq.order_history WHERE order_id=$1`, retryOrder).Scan(&version))
	extension := retryUntil.Add(2 * time.Hour)
	patch := fmt.Sprintf(`{"expected_version":%d,"deadline":%q,"reason":"Seller asks for a new proof"}`, version, extension.Format(time.RFC3339Nano))
	// This fixture has the rejected review confirmed; an explicit seller
	// decision creates a separate grant and immutable order history revision.
	call(seller, "PATCH", sellerRetry+"/deadline", "d23-manual", patch, 200)
	call(seller, "PATCH", sellerRetry+"/deadline", "d23-manual", patch, 200)
	must(admin.QueryRow(ctx, `SELECT count(*)=1 AND bool_and(deadline=$2) FROM tezroq.transfer_retry_grants WHERE order_id=$1 AND NOT automatic`, retryOrder, extension).Scan(&once))
	if !once {
		t.Fatal("D11 seller retry grant is not immutable/replay-safe")
	}
	start(retryBuyer, retryOrder, "d23-third", 201)
	must(admin.QueryRow(ctx, `SELECT hold_expires_at=$2 FROM tezroq.orders WHERE id=$1`, retryOrder, originalTransferDeadline).Scan(&once))
	if !once {
		t.Fatal("D11 seller extension overwrote original snapshot")
	}
	exec(`UPDATE tezroq.reservations SET expires_at=now()-interval '1 second' WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, retryOrder)
	for range 2 {
		must(inventory.Sweep(ctx, wp))
	}
	must(admin.QueryRow(ctx, `SELECT o.status='cancelled' AND r.status='released' AND (SELECT count(*) FROM tezroq.order_history WHERE order_id=o.id AND reason='system_transfer_hold_expired')=1 FROM tezroq.orders o JOIN tezroq.reservations r ON r.id=o.reservation_id WHERE o.id=$1`, retryOrder).Scan(&once))
	if !once {
		t.Fatal("D23 verified missing funds and elapsed manual retry did not expire once")
	}
	// A longer original deadline comes from a different frozen store policy.
	exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id) VALUES($1,$2,1,1,'{"storefront":{"color":"#126755","logo":"","open":true,"require_name":true,"require_phone":true,"product_link":"","pickup_address":"Markaz 2","pickup_hours":"09:00"}}',$3)`, orgB, shopB, ownerB)
	exec(`INSERT INTO tezroq.sales_policies(organization_id,store_id,version,terms,actor_id,activated_at) VALUES($1,$2,1,'{"path":"direct","consultation":false,"pickup":true,"delivery":false,"payments":[{"method":"transfer","timing":"full","fulfillments":["pickup"]}],"deadlines":{"cash_hold_minutes":1440,"transfer_minutes":120,"receipt_review_minutes":1440,"quote_minutes":4320,"individual_payment_minutes":1440,"pickup_minutes":2880}}',$3,now())`, orgB, shopB, ownerB)
	exec(`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id) VALUES($1,$2,1,'live',$3)`, orgB, shopB, ownerB)
	longOrder := placeIn("chek-b", retryBuyer, "d23-long", "transfer")
	longHistory := historyB + "/" + longOrder
	longAttempt := call(retryBuyer, "POST", longHistory+"/payment-attempts", "d23-long-attempt", "{}", 201)["attempt_id"].(string)
	check(upload(retryBuyer, longHistory+"/payment-attempts/"+longAttempt+"/receipt", receiptImage(123)), 201)
	var longOriginal time.Time
	must(admin.QueryRow(ctx, `SELECT hold_expires_at FROM tezroq.orders WHERE id=$1`, longOrder).Scan(&longOriginal))
	call(sellerB, "POST", storeRootB+"payment-receipts/"+longAttempt+"/review", "", noMoney, 200, `"retry_until":`)
	must(admin.QueryRow(ctx, `SELECT g.deadline= o.hold_expires_at AND g.deadline>rv.reviewed_at+interval '1 hour' FROM tezroq.transfer_retry_grants g JOIN tezroq.orders o ON o.id=g.order_id JOIN tezroq.receipt_reviews rv ON rv.attempt_id=g.attempt_id WHERE g.order_id=$1`, longOrder).Scan(&once))
	if !once {
		t.Fatal("D23 original longer deadline was reduced")
	}
	// Rejection without a verified missing payment never asks the customer
	// to pay again. An order with this unresolved proof cannot auto-release.
	unresolved := placeIn("chek-b", retryBuyer, "d23-unresolved", "transfer")
	uh := historyB + "/" + unresolved
	ua := call(retryBuyer, "POST", uh+"/payment-attempts", "d23-unresolved-attempt", "{}", 201)["attempt_id"].(string)
	check(upload(retryBuyer, uh+"/payment-attempts/"+ua+"/receipt", receiptImage(124)), 201)
	call(sellerB, "POST", storeRootB+"payment-receipts/"+ua+"/review", "", `{"decision":"rejected","reason":"Bankni tekshirish kerak"}`, 200)
	call(retryBuyer, "GET", uh, "", "", 200, `"retry_blocked":true`)
	call(retryBuyer, "POST", uh+"/payment-attempts", "unverified-retry", "{}", 409)
	exec(`UPDATE tezroq.reservations SET expires_at=now()-interval '1 second' WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, unresolved)
	must(inventory.Sweep(ctx, wp))
	must(admin.QueryRow(ctx, `SELECT status='active' FROM tezroq.reservations WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, unresolved).Scan(&once))
	if !once {
		t.Fatal("unverified rejection released stock")
	}

	must(admin.QueryRow(ctx, `SELECT max(version) FROM tezroq.order_history WHERE order_id=$1`, unresolved).Scan(&version))
	manualUntil := time.Now().UTC().Add(2 * time.Hour)
	unverifiedPath := storeRootB + "orders/" + unresolved + "/deadline"
	invalidManual := fmt.Sprintf(`{"expected_version":%d,"deadline":%q,"reason":"Check again"}`, version, manualUntil.Format(time.RFC3339Nano))
	call(sellerB, "PATCH", unverifiedPath, "manual-no-confirm", invalidManual, 403)
	verifiedManual := fmt.Sprintf(`{"expected_version":%d,"deadline":%q,"reason":"Bank checked","no_money_confirmed":true}`, version, manualUntil.Format(time.RFC3339Nano))
	call(sellerB, "PATCH", unverifiedPath, "manual-confirm", verifiedManual, 200)
	call(sellerB, "PATCH", unverifiedPath, "manual-confirm", verifiedManual, 200)
	nextUnresolved := call(retryBuyer, "POST", uh+"/payment-attempts", "verified-manual-retry", "{}", 201)["attempt_id"].(string)
	check(upload(retryBuyer, uh+"/payment-attempts/"+nextUnresolved+"/receipt", receiptImage(125)), 201)
	call(sellerB, "POST", storeRootB+"payment-receipts/"+nextUnresolved+"/review", "", noMoney, 200)
	call(retryBuyer, "GET", uh, "", "", 200, `"retry_blocked":true`)
	must(admin.QueryRow(ctx, `SELECT count(*)=1 AND NOT bool_or(automatic) FROM tezroq.transfer_retry_grants WHERE order_id=$1`, unresolved).Scan(&once))
	if !once {
		t.Fatal("manual first grant allowed an additional automatic retry")
	}

	// KHA-153 P4 reconciliation: all amounts use the same verified money
	// ledger. A different real credit is not a fabricated expected amount.
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		return inventory.Apply(ctx, tx, owner, org, shop, "p4-fixture-stock", inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: variants["chek"], Quantity: "20"})
	}))
	exec(`UPDATE tezroq.variants SET price_minor=32000000 WHERE id=$1`, variants["chek"])
	exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id) VALUES($1,$2,1,1,'{"storefront":{"color":"#126755","logo":"","open":true,"require_name":true,"require_phone":true,"product_link":"","pickup_address":"Markaz","pickup_hours":"09:00"}}',$3)`, org, shop, owner)
	exec(`INSERT INTO tezroq.sales_policies(organization_id,store_id,version,terms,actor_id,activated_at) VALUES($1,$2,1,'{"path":"direct","consultation":false,"pickup":true,"delivery":false,"payments":[{"method":"transfer","timing":"advance","percent":30,"fulfillments":["pickup"]}],"deadlines":{"cash_hold_minutes":1440,"transfer_minutes":15,"receipt_review_minutes":1440,"quote_minutes":4320,"individual_payment_minutes":1440,"pickup_minutes":2880}}',$3,now())`, org, shop, owner)
	exec(`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id) VALUES($1,$2,1,'live',$3)`, org, shop, owner)
	p4 := enter("7205")
	actualProof := func(order, key, received string, pixel uint8) string {
		t.Helper()
		a := start(p4, order, key+"-attempt", 201)
		check(upload(p4, receipt(order, a), receiptImage(pixel)), 201)
		body := fmt.Sprintf(`{"decision":"accepted","reference":%q,"received_minor":%q}`, key, received)
		res := call(seller, "POST", reviewPath+"/"+a+"/review", "", body, 200, `"received_minor":`+fmt.Sprintf("%q", received))
		again := call(seller, "POST", reviewPath+"/"+a+"/review", "", body, 200)
		if res["payment_id"] != again["payment_id"] {
			t.Fatal("actual bank credit replay duplicated")
		}
		return res["payment_id"].(string)
	}
	under := place(p4, "d16-under", "transfer")
	call(p4, "GET", history+"/"+under, "", "", 200, `"advance_minor":"9600000"`, `"due_minor":"9600000"`)
	actualProof(under, "D16-90", "9000000", 131)
	call(p4, "GET", history+"/"+under, "", "", 200, `"due_minor":"600000"`, `"paid_minor":"9000000"`, `"remaining_minor":"23000000"`)
	exec(`UPDATE tezroq.reservations SET expires_at=now()-interval '1 second' WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, under)
	must(inventory.Sweep(ctx, wp))
	must(admin.QueryRow(ctx, `SELECT o.status='pending' AND r.status='active' FROM tezroq.orders o JOIN tezroq.reservations r ON r.id=o.reservation_id WHERE o.id=$1`, under).Scan(&once))
	if !once {
		t.Fatal("D16 partial credit lost stock")
	}
	actualProof(under, "D16-6", "600000", 132)
	call(p4, "GET", history+"/"+under, "", "", 200, `"paid_minor":"9600000"`, `"remaining_minor":"22400000"`)
	must(admin.QueryRow(ctx, `SELECT max(version) FROM tezroq.order_history WHERE order_id=$1`, under).Scan(&version))
	call(seller, "POST", storeA+"orders/"+under+"/transitions", "d16-confirm", fmt.Sprintf(`{"expected_version":%d,"status":"confirmed","reason":"Advance received"}`, version), 200)
	// C17/A11: accepted partial balance and a declined next proof preserve
	// previously confirmed advance and balance; next retry is only remaining.
	actualProof(under, "C17-100", "10000000", 133)
	residual := start(p4, under, "c17-next", 201)
	check(upload(p4, receipt(under, residual), receiptImage(134)), 201, `"amount_minor":"12400000"`)
	call(seller, "POST", reviewPath+"/"+residual+"/review", "", noMoney, 200, `"retry_until":`)
	call(p4, "GET", history+"/"+under, "", "", 200, `"paid_minor":"19600000"`, `"remaining_minor":"12400000"`, `"due_minor":"12400000"`)
	call(p4, "POST", history+"/"+under+"/payment-attempts", "c17-retry", "{}", 201, `"amount_minor":"12400000"`)

	more := place(p4, "d17-more", "transfer")
	actualProof(more, "D17-100", "10000000", 135)
	call(p4, "GET", history+"/"+more, "", "", 200, `"paid_minor":"10000000"`, `"remaining_minor":"22000000"`, `"due_minor":"22000000"`)
	excess := place(p4, "d17-excess", "transfer")
	excessPayment := actualProof(excess, "D17-325", "32500000", 136)
	call(p4, "GET", history+"/"+excess, "", "", 200, `"paid_minor":"32500000"`, `"remaining_minor":"0"`, `"refund_due_minor":"500000"`, `"due_minor":"0"`)
	must(admin.QueryRow(ctx, `SELECT actual_reason IS NOT NULL AND expected_now_minor=9600000 AND order_status_at_receipt='pending' FROM tezroq.payments WHERE id=$1`, excessPayment).Scan(&once))
	if !once {
		t.Fatal("D17 actual receipt audit missing")
	}
	refundPath := storeA + "payments/" + excessPayment + "/refunds"
	excessRefund := `{"amount_minor":"500000","currency":"UZS","reason":"Overpayment"}`
	call(seller, "POST", refundPath, "d17-refund", excessRefund, 201)
	call(seller, "POST", refundPath+"/confirm", "d17-refund", excessRefund, 201)
	call(seller, "POST", refundPath+"/confirm", "d17-refund", excessRefund, 201)
	call(seller, "POST", refundPath, "d17-extra", `{"amount_minor":"1","currency":"UZS","reason":"Too much"}`, 409)
	call(p4, "GET", history+"/"+excess, "", "", 200, `"paid_minor":"32000000"`, `"refund_due_minor":"0"`)

	// D19: the last unit is reassigned after timeout. Late verified cash/bank
	// credit must be recorded against the old closed order without taking stock.
	var lastVariant string
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		w, err := catalog.Open(ctx, tx, owner, org, shop)
		if err != nil {
			return err
		}
		category, err := w.Category(ctx, "P4 Late fixture", nil)
		if err != nil {
			return err
		}
		product, err := w.Create(ctx, catalog.Product{Category: category, Name: "Oxirgi dona", Unit: "pcs", Variants: []catalog.Variant{{SKU: "P4-LAST"}}})
		if err != nil {
			return err
		}
		if err = w.Transition(ctx, product, "published"); err != nil {
			return err
		}
		if err = tx.QueryRow(ctx, `SELECT id::text FROM tezroq.variants WHERE product_id=$1`, product).Scan(&lastVariant); err != nil {
			return err
		}
		return inventory.Apply(ctx, tx, owner, org, shop, "p4-last-receipt", inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: lastVariant, Quantity: "1"})
	}))
	exec(`UPDATE tezroq.variants SET price_minor=32000000 WHERE id=$1`, lastVariant)
	variants["chek"] = lastVariant
	late := place(p4, "d19-late", "transfer")
	exec(`UPDATE tezroq.reservations SET expires_at=now()-interval '1 second' WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$1)`, late)
	must(inventory.Sweep(ctx, wp))
	otherBuyer := enter("7206")
	reassigned := place(otherBuyer, "d19-reassigned", "transfer")
	latePath := storeA + "orders/" + late + "/payments"
	lateBody := `{"amount_minor":"9600000","currency":"UZS","method":"bank","reference":"D19-LATE","confirmed":true,"actual_reason":"Verified late bank credit"}`
	call(seller, "POST", latePath, "d19-unverified", `{"amount_minor":"9600000","currency":"UZS","method":"bank","reference":"D19-LATE","confirmed":true}`, 409)
	firstLate := call(seller, "POST", latePath, "d19-actual", lateBody, 201)
	sameLate := call(seller, "POST", latePath, "d19-actual", lateBody, 201)
	if firstLate["id"] != sameLate["id"] {
		t.Fatal("D19 duplicate late receipt")
	}
	call(seller, "POST", latePath, "d19-different-key", lateBody, 409)
	call(p4, "GET", history+"/"+late, "", "", 200, `"status":"cancelled"`, `"paid_minor":"9600000"`, `"refund_due_minor":"9600000"`, `"stock_review":true`)
	must(admin.QueryRow(ctx, `SELECT (SELECT status='cancelled' FROM tezroq.orders WHERE id=$1) AND (SELECT status='active' FROM tezroq.reservations WHERE id=(SELECT reservation_id FROM tezroq.orders WHERE id=$2))
 AND (SELECT on_hand=1 AND reserved=1 FROM tezroq.stock_balances WHERE store_id=$3 AND variant_id=$4)
 AND (SELECT count(*) FROM tezroq.payments WHERE order_id=$1)=1`, late, reassigned, shop, lastVariant).Scan(&once))
	if !once {
		t.Fatal("D19 late receipt reopened order or took another reservation")
	}

	// Resolving a late cancelled order's refund removes the open stock-review
	// task, but never reopens it or changes the newly assigned reservation.
	dashReview := func(want bool) {
		t.Helper()
		d := call(seller, "GET", storeA+"dashboard", "", "", 200)
		found := false
		for _, row := range d["items"].([]any) {
			item := row.(map[string]any)
			if item["Kind"] == "review" && item["OrderID"] == late {
				found = true
			}
		}
		if found != want {
			t.Fatalf("late receipt dashboard reconciliation task = %v want %v", found, want)
		}
	}
	dashReview(true)
	lateRefund := storeA + "payments/" + firstLate["id"].(string) + "/refunds"
	lr := `{"amount_minor":"9600000","currency":"UZS","reason":"Return late deposit"}`
	call(seller, "POST", lateRefund, "d19-refund", lr, 201)
	call(seller, "POST", lateRefund+"/confirm", "d19-refund", lr, 201)
	call(p4, "GET", history+"/"+late, "", "", 200, `"status":"cancelled"`, `"refund_due_minor":"0"`, `"paid_minor":"0"`)
	must(admin.QueryRow(ctx, `SELECT stock_review_at IS NULL AND status='cancelled' FROM tezroq.orders WHERE id=$1`, late).Scan(&once))
	if !once {
		t.Fatal("resolved late refund still has open stock review")
	}
	dashReview(false)

}
