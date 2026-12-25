package database

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// signedInitData builds Mini App data the way Telegram signs it.
func signedInitData(token, user string) string {
	fields := "auth_date=" + strconv.FormatInt(time.Now().Unix()-1, 10) + "\nuser={\"id\":" + user + "}"
	key := hmac.New(sha256.New, []byte("WebAppData"))
	key.Write([]byte(token))
	mac := hmac.New(sha256.New, key.Sum(nil))
	mac.Write([]byte(fields))
	v := url.Values{"hash": {hex.EncodeToString(mac.Sum(nil))}}
	for _, line := range strings.Split(fields, "\n") {
		name, value, _ := strings.Cut(line, "=")
		v.Set(name, value)
	}
	return v.Encode()
}

// checkBuyer runs the B16 acceptance over HTTP: a product link opens the
// variants, the buyer orders, the seller confirms and the buyer sees it.
func checkBuyer(t *testing.T, dsn string) {
	const (
		org       = "10000000-0000-4000-8000-0000000000b1"
		shop      = "20000000-0000-4000-8000-0000000000b1"
		sibling   = "20000000-0000-4000-8000-0000000000b2"
		branch    = "d0000000-0000-4000-8000-0000000000b1"
		warehouse = "e0000000-0000-4000-8000-0000000000b1"
		owner     = "30000000-0000-4000-8000-0000000000b1"
		token     = "1:test"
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

	exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,'buyer-owner@example.org')`, owner)
	exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,'Mini')`, org)
	for i, id := range []string{shop, sibling} {
		slug := []string{"mini", "mini-ikki"}[i]
		exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)`, org, id, slug)
		exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, org, id, branch)
		exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, org, id, branch, warehouse)
	}
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')`, org, shop, owner)
	h := sha256.Sum256([]byte("buyer-owner"))
	exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email','buyer-owner@example.org',$2,$3)`, h[:], org, shop)
	var product, variant string
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		w, err := catalog.Open(ctx, tx, owner, org, shop)
		if err != nil {
			return err
		}
		category, err := w.Category(ctx, "Ko‘ylaklar", nil)
		if err != nil {
			return err
		}
		if product, err = w.Create(ctx, catalog.Product{Category: category, Name: "Atlas", Unit: "pcs", Variants: []catalog.Variant{{SKU: "ATLAS-M", Options: map[string]string{"size": "M"}}}}); err != nil {
			return err
		}
		if err = w.Transition(ctx, product, "published"); err != nil {
			return err
		}
		if err = tx.QueryRow(ctx, `SELECT id::text FROM tezroq.variants WHERE product_id=$1`, product).Scan(&variant); err != nil {
			return err
		}
		return inventory.Apply(ctx, tx, owner, org, shop, "buyer-receipt", inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: variant, Quantity: "2"})
	}))
	exec(`UPDATE tezroq.variants SET price_minor=24900000 WHERE id=$1`, variant)

	router := chi.NewRouter()
	service := login.Service{DB: pool, Origin: origin, Buyer: func(raw string, now time.Time) (login.Account, []byte) { return integrations.Telegram(token, raw, now) }}
	service.Register(router)
	stores := store.Handler{DB: pool, Origin: origin}
	catalog.Register(router, stores)
	cart.Register(router, stores)
	type caller struct{ cookie, telegram, origin string }
	call := func(c caller, method, path, key, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", c.origin)
		r.Header.Set("Idempotency-Key", key)
		r.Header.Set("X-Telegram-User", c.telegram)
		if c.cookie != "" {
			r.AddCookie(&http.Cookie{Name: "__Host-session", Value: c.cookie})
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	expect := func(c caller, method, path, key, body string, status int, contains ...string) string {
		t.Helper()
		w := call(c, method, path, key, body)
		if w.Code != status {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, status, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("%s %s: missing %s in %s", method, path, part, w.Body)
			}
		}
		return w.Body.String()
	}
	enter := func(telegram string) caller {
		t.Helper()
		body, err := json.Marshal(map[string]string{"initData": signedInitData(token, telegram)})
		must(err)
		w := call(caller{origin: origin}, "POST", "auth/telegram", "", string(body))
		if w.Code != 204 || len(w.Result().Cookies()) != 1 {
			t.Fatalf("Mini App login %d", w.Code)
		}
		return caller{w.Result().Cookies()[0].Value, telegram, origin}
	}
	first, second := enter("7001"), enter("7002")
	seller := caller{"buyer-owner", "", origin}

	// The link opens the variants and gives no identity.
	expect(caller{}, "GET", "shop/mini/products/"+product, "", "", 200, variant, `"M"`)
	expect(caller{}, "GET", "shop/mini", "", "", 200, `"open":true`, `"sales_path":"direct"`, `"consultation":false`, `"type":"pickup"`)
	expect(caller{}, "GET", "shop/mini", "", "", 200, `"layout":"grid"`, `"comment":false`, `"color":""`, `"logo_url":""`)
	expect(caller{}, "GET", "shop/yo-q", "", "", 404)
	order := func(quantity, extra, revision string) string {
		extra += options(shop, "cash", way(extra))
		return `{"lines":[{"variant_id":"` + variant + `","quantity":"` + quantity + `"}],"name":"Ali","phone":"90 111 22 33"` + extra + `,"pricing_revision":"` + revision + `"}`
	}
	const preview, checkout, history = "shop/mini/checkout/preview", "shop/mini/checkout", "shop/mini/me/orders"
	for _, c := range []caller{{"", "7001", origin}, {seller.cookie, "", origin}, {first.cookie, "7002", origin}, {first.cookie, "", origin}} {
		expect(c, "GET", history, "", "", 401)
		expect(c, "POST", checkout, "none", order("1", "", "x"), 401)
	}
	expect(caller{first.cookie, "7001", "https://evil.example"}, "POST", checkout, "none", order("1", "", "x"), 403)
	expect(first, "GET", "stores/"+shop+"/orders", "", "", 401)

	// Delivery is refused until the store sets a rate.
	delivery := `,"comment":" Qo‘ng‘iroq qiling ","delivery":{"address":"Chilonzor 9"},"recipient":{"name":"Vali","phone":"901112244"}`
	expect(first, "POST", preview, "", order("1", delivery, ""), 409, "FULFILLMENT_UNAVAILABLE")
	exec(`UPDATE tezroq.stores SET delivery_rates='{"Flat":1500000}' WHERE id=$1`, shop)
	expect(caller{}, "GET", "shop/mini", "", "", 200, `"type":"delivery"`, `"price_minor":"1500000"`)
	quote := func(c caller, quantity, extra string) string {
		t.Helper()
		var out struct {
			Revision string `json:"pricing_revision"`
		}
		must(json.Unmarshal([]byte(expect(c, "POST", preview, "", order(quantity, extra, ""), 200)), &out))
		return out.Revision
	}
	expect(first, "POST", preview, "", order("1", delivery, ""), 200, `"total_minor":"26400000"`, `"delivery_minor":"1500000"`)
	expect(first, "POST", preview, "", order("3", "", ""), 409, "INSUFFICIENT_STOCK", `"available":"2"`)
	expect(first, "POST", checkout, "stale", order("1", "", "stale"), 409, "PRICE_CHANGED")
	expect(first, "POST", checkout, "", order("1", "", "stale"), 422)
	for path, body := range map[string]string{
		"phone":           strings.Replace(order("1", "", "x"), "90 111 22 33", "00 000 00 00", 1),
		"recipient.phone": strings.Replace(order("1", delivery, "x"), "901112244", "+998000000000", 1),
	} {
		expect(first, "POST", checkout, "zeros", body, 422, "INVALID_FIELD", `"path":"`+path+`"`)
	}

	// Repeated taps create one order.
	body := order("1", delivery, quote(first, "1", delivery))
	replies := make(chan *httptest.ResponseRecorder, 10)
	for range 10 {
		go func() { replies <- call(first, "POST", checkout, "tap", body) }()
	}
	var id string
	made := 0
	for range 10 {
		w := <-replies
		var out map[string]string
		if w.Code != 200 && w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &out) != nil || id != "" && out["order_id"] != id {
			t.Fatalf("repeated checkout %d %s", w.Code, w.Body)
		}
		id = out["order_id"]
		if w.Code == 201 {
			made++
		}
	}
	if made != 1 {
		t.Fatalf("%d orders created", made)
	}
	expect(first, "POST", checkout, "tap", order("2", delivery, "x"), 409, "IDEMPOTENCY_KEY_REUSED", `"order_id":"`+id+`"`)
	expect(second, "POST", preview, "", order("2", "", ""), 409, `"available":"1"`)
	expect(second, "POST", checkout, "too-many", order("2", "", "x"), 409, "PRICE_CHANGED")

	// Nobody else sees the order, and one account is not linked across stores.
	expect(second, "GET", history, "", "", 200, `"items":[]`)
	expect(second, "GET", history+"/"+id, "", "", 404)
	expect(first, "GET", "shop/mini-ikki/me/orders", "", "", 200, `"items":[]`)
	expect(first, "GET", "shop/mini-ikki/me/orders/"+id, "", "", 404)
	expect(first, "GET", "shop/bahor/me/orders/"+id, "", "", 404)
	expect(first, "GET", history+"/not-a-uuid", "", "", 404)

	// The seller receives the order with the contact and confirms it.
	// The name in Telegram replaces neither the orderer nor the recipient.
	const people = `"orderer":{"name":"Ali","phone":"+998901112233"}`
	const recipient = `"recipient":{"name":"Vali","phone":"+998901112244"}`
	exec("UPDATE tezroq.customers SET display_name='Profil' WHERE id=(SELECT customer_id FROM tezroq.customer_orders WHERE order_id=$1)", id)
	expect(seller, "GET", "stores/"+shop+"/orders", "", "", 200, id, `"order_number":1001`, `"customer_name":"Ali"`, `"recipient_name":"Vali"`)
	for _, search := range []string{"1001", "%E2%84%961001", "%231001", "%23" + id[28:], "Vali", "ali,", "901112244"} {
		expect(seller, "GET", "stores/"+shop+"/orders?q="+search, "", "", 200, id, `"pending":1`)
	}
	for _, search := range []string{"1002", "%E2%84%96100", "%231"} {
		if got := expect(seller, "GET", "stores/"+shop+"/orders?q="+search, "", "", 200, `"pending":0`); strings.Contains(got, id) {
			t.Fatalf("the search %s found the order", search)
		}
	}
	expect(first, "GET", history+"/"+id, "", "", 200, `"order_number":1001`, people, recipient, `"other_recipient":true`)
	expect(seller, "GET", "stores/"+shop+"/orders/"+id, "", "", 200, `"order_number":1001`, people, recipient, `"other_recipient":true`, "Ali, +998901112233", "Chilonzor 9", `"recipient_name":"Vali"`, "+998901112244", `"comment":"Qo‘ng‘iroq qiling"`)
	expect(first, "GET", history, "", "", 200, id, `"status":"pending"`, `"options":["M"]`)
	expect(seller, "POST", "stores/"+shop+"/orders/"+id+"/transitions", "confirm", `{"expected_version":1,"status":"confirmed","reason":"internal-reason"}`, 200)
	expect(first, "GET", history, "", "", 200, `"status":"confirmed"`)
	detail := expect(first, "GET", history+"/"+id, "", "", 200, `"status":"confirmed"`, `"total_minor":"26400000"`, `"pending"`, "Chilonzor 9", "Qo‘ng‘iroq qiling")
	if strings.Contains(detail, "internal-reason") {
		t.Fatal("staff reason reached the buyer")
	}

	// A closed store takes no new orders but still answers a repeated request.
	exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id)
 VALUES ($1,$2,1,1,'{"storefront":{"color":"#126755","logo":"","open":false,"require_name":true,"require_phone":true,"product_link":"","description":"Tikilgan kiyim","layout":"list","comment":true}}',$3)`, org, shop, owner)
	expect(caller{}, "GET", "shop/mini", "", "", 200, `"open":false`, `"color":"#126755"`, `"description":"Tikilgan kiyim"`, `"layout":"list"`, `"comment":true`)
	expect(first, "POST", preview, "", order("1", "", ""), 409, "STORE_CLOSED")
	expect(first, "POST", checkout, "tap", body, 200, id)
	exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id) VALUES ($1,$2,2,1,'{}',$3)`, org, shop, owner)

	// A suspended store shows its catalog, but it takes no orders and no seller changes.
	exec(`UPDATE tezroq.stores SET suspended_at=now(),suspended_reason='test' WHERE id=$1`, shop)
	expect(caller{}, "GET", "shop/mini", "", "", 200, `"open":false`)
	expect(caller{}, "GET", "shop/mini/products", "", "", 200, "Atlas")
	expect(first, "POST", checkout, "suspended", body, 409, "STORE_CLOSED")
	expect(seller, "GET", "stores/"+shop+"/orders/"+id, "", "", 200, id)
	expect(seller, "POST", "stores/"+shop+"/orders/"+id+"/transitions", "frozen", `{"expected_version":2,"status":"processing","reason":"x"}`, 403, "STORE_SUSPENDED")
	exec(`UPDATE tezroq.stores SET suspended_at=NULL,suspended_reason=NULL WHERE id=$1`, shop)
	expect(caller{}, "GET", "shop/mini", "", "", 200, `"open":true`)

	// One buyer cannot hold all the stock. The newest order comes first.
	exec(`UPDATE tezroq.stock_balances SET on_hand=100 WHERE store_id=$1`, shop)
	body = order("1", "", quote(first, "1", ""))
	latest := ""
	for i := range 10 {
		var out map[string]string
		must(json.Unmarshal([]byte(expect(first, "POST", checkout, "hold-"+strconv.Itoa(i), body, 201)), &out))
		latest = out["order_id"]
	}
	expect(first, "POST", checkout, "hold-10", body, 429, "TOO_MANY_ORDERS")
	var page struct {
		Items []struct {
			ID string `json:"order_id"`
		}
		Next string `json:"next_cursor"`
	}
	must(json.Unmarshal([]byte(expect(first, "GET", history+"?limit=1", "", "", 200)), &page))
	if len(page.Items) != 1 || page.Items[0].ID != latest || page.Next != latest {
		t.Fatalf("newest order is not first: %+v", page)
	}
	if strings.Contains(expect(first, "GET", history+"?cursor="+page.Next, "", "", 200, id), latest) {
		t.Fatal("cursor repeats the previous page")
	}
	var profiles, members int
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.buyers WHERE organization_id=$1),
 (SELECT count(*) FROM tezroq.memberships m JOIN tezroq.buyers b ON b.user_id=m.user_id)`, org).Scan(&profiles, &members))
	if profiles != 1 || members != 0 {
		t.Fatalf("%d buyer profiles, %d memberships", profiles, members)
	}
}
