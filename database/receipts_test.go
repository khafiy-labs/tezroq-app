package database

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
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
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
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
// changes, repeats, refusals and the cleanup of lost uploads.
func checkReceipts(t *testing.T, dsn string) {
	const (
		org, shop         = "10000000-0000-4000-8000-0000000e2001", "20000000-0000-4000-8000-0000000e2001"
		branch, warehouse = "d0000000-0000-4000-8000-0000000e2001", "e0000000-0000-4000-8000-0000000e2001"
		owner             = "30000000-0000-4000-8000-0000000e2001"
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

	exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,'chek@example.org')`, owner)
	exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,'Chek')`, org)
	exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,'Chek','chek')`, org, shop)
	exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, org, shop, branch)
	exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, org, shop, branch, warehouse)
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')`, org, shop, owner)
	h := sha256.Sum256([]byte("chek-owner"))
	exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email','chek@example.org',$2,$3)`, h[:], org, shop)
	exec(`INSERT INTO tezroq.payment_methods(organization_id,store_id,method,enabled,kind,holder,account,confirmed_at,confirmed_by)
 VALUES ($1,$2,'transfer',true,'card','ALI VALIYEV','0000111122223333',now(),$3)`, org, shop, owner)
	var variant string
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

	router := chi.NewRouter()
	service := login.Service{DB: pool, Origin: origin, Buyer: func(raw string, now time.Time) (login.Account, []byte) { return integrations.Telegram(token, raw, now) }}
	service.Register(router)
	bucket := &receiptBucket{data: map[string][]byte{}}
	stores := store.Handler{DB: pool, Origin: origin, Media: bucket}
	cart.Register(router, stores)
	payment.Register(router, stores, payment.Sandbox{})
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
	place := func(c caller, key, method string) string {
		t.Helper()
		body := func(revision string) string {
			return `{"lines":[{"variant_id":"` + variant + `","quantity":"1"}],"name":"Ali","phone":"901112233"` + options(shop, method, "pickup") + `,"pricing_revision":"` + revision + `"}`
		}
		revision := call(c, "POST", "shop/chek/checkout/preview", "", body(""), 200)["pricing_revision"].(string)
		return call(c, "POST", "shop/chek/checkout", key, body(revision), 201)["order_id"].(string)
	}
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
	exec(`INSERT INTO tezroq.users(id,email) VALUES($1,'chek-viewer@example.org')`, viewerID)
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES($1,$2,$3,'seller')`, org, shop, viewerID)
	vh := sha256.Sum256([]byte("chek-viewer"))
	exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email','chek-viewer@example.org',$2,$3)`, vh[:], org, shop)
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
	reject := `{"decision":"rejected","reason":"Summa mos emas"}`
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
	exec(`INSERT INTO tezroq.users(id,email) VALUES($1,'chek2@example.org')`, owner2)
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES($1,$2,$3,'owner')`, org, shop, owner2)
	hh := sha256.Sum256([]byte("chek-owner-2"))
	exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email','chek2@example.org',$2,$3)`, hh[:], org, shop)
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
}
