package database

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/pressly/goose/v3"
)

// checkProfiles covers the saved checkout data of a buyer: the first order,
// the prefill, the phone from Telegram, two stores and the seller panel.
func checkProfiles(t *testing.T, dsn string) {
	const (
		org    = "10000000-0000-4000-8000-0000001300f1"
		shopA  = "20000000-0000-4000-8000-0000001300f1"
		shopB  = "20000000-0000-4000-8000-0000001300f2"
		branch = "d0000000-0000-4000-8000-0000001300f1"
		stock  = "e0000000-0000-4000-8000-0000001300f1"
		owner  = "3f000000-0000-4000-8000-0000001300f1"
		clerk  = "3f000000-0000-4000-8000-0000001300f2"
		token  = "9400:test"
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
	count := func(sql string, args ...any) (n int) {
		t.Helper()
		must(admin.QueryRow(ctx, sql, args...).Scan(&n))
		return n
	}
	u, err := url.Parse(dsn)
	must(err)
	u.User = url.User(API)
	pool, err := Open(ctx, u.String(), API, "2", 2*time.Second)
	must(err)
	defer pool.Close()

	exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,'profile-owner@example.org'),($2,'profile-clerk@example.org')`, owner, clerk)
	exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,'Profil')`, org)
	variants := map[string]string{}
	for i, shop := range []string{shopA, shopB} {
		slug := []string{"profil-a", "profil-b"}[i]
		exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug,delivery_rates) VALUES ($1,$2,$3,$3,'{"Flat":100}')`, org, shop, slug)
		exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, org, shop, branch)
		exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, org, shop, branch, stock)
		exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')`, org, shop, owner)
		for cookie, email := range map[string]string{"profile-owner-": "profile-owner@example.org", "profile-clerk-": "profile-clerk@example.org"} {
			h := sha256.Sum256([]byte(cookie + slug))
			exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email',$2,$3,$4)`, h[:], email, org, shop)
		}
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			w, err := catalog.Open(ctx, tx, owner, org, shop)
			if err != nil {
				return err
			}
			category, err := w.Category(ctx, "Ko‘ylaklar", nil)
			if err != nil {
				return err
			}
			product, err := w.Create(ctx, catalog.Product{Category: category, Name: "Atlas", Unit: "pcs", Variants: []catalog.Variant{{SKU: "P-" + slug, Options: map[string]string{"size": "M"}}}})
			if err != nil {
				return err
			}
			if err = w.Transition(ctx, product, "published"); err != nil {
				return err
			}
			var id string
			if err = tx.QueryRow(ctx, `SELECT id::text FROM tezroq.variants WHERE product_id=$1`, product).Scan(&id); err != nil {
				return err
			}
			variants[slug] = id
			return inventory.Apply(ctx, tx, owner, org, shop, "profile-receipt-"+slug, inventory.Movement{Kind: "receipt", Warehouse: stock, Variant: id, Quantity: "50"})
		}))
		exec(`UPDATE tezroq.variants SET price_minor=1000 WHERE id=$1`, variants[slug])
	}
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'seller')`, org, shopA, clerk)

	router := chi.NewRouter()
	service := login.Service{DB: pool, Origin: origin, Buyer: func(raw string, now time.Time) (login.Account, []byte) { return integrations.Telegram(token, raw, now) }}
	service.Register(router)
	stores := store.Handler{DB: pool, Origin: origin, Bot: 9400}
	cart.Register(router, stores)
	router.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(pool, "9400", "secret", &bot.Service{DB: pool}, nil))
	type caller struct{ cookie, telegram string }
	send := func(c caller, method, path, key, body, source string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", source)
		r.Header.Set("Idempotency-Key", key)
		r.Header.Set("X-Telegram-User", c.telegram)
		r.AddCookie(&http.Cookie{Name: "__Host-session", Value: c.cookie})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	expect := func(c caller, method, path, key, body string, status int, contains ...string) string {
		t.Helper()
		w := send(c, method, path, key, body, origin)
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
	entered := 0
	enter := func(id, names string) caller {
		t.Helper()
		entered++
		// The extra field makes every signature different.
		body, err := json.Marshal(map[string]string{"initData": signedInitData(token, id+names+`,"n":`+strconv.Itoa(entered))})
		must(err)
		w := send(caller{}, "POST", "auth/telegram", "", string(body), origin)
		if w.Code != 204 {
			t.Fatalf("Mini App login %d", w.Code)
		}
		return caller{w.Result().Cookies()[0].Value, id}
	}
	type profile struct {
		Saved      bool
		Name       string
		Phone      string
		Verified   bool `json:"phone_verified"`
		Username   string
		Shared     string `json:"telegram_phone"`
		Can        bool   `json:"can_request_contact"`
		Addresses  []struct{ Address, Zone string }
		Recipients []struct{ Name, Phone, Address string }
	}
	read := func(c caller, slug string) (p profile) {
		t.Helper()
		must(json.Unmarshal([]byte(expect(c, "GET", "shop/"+slug+"/me/profile", "", "", 200)), &p))
		return p
	}
	orders := 0
	// place sends one order with the fields in extra.
	place := func(c caller, slug, extra string) string {
		t.Helper()
		orders++
		shop := shopA
		if slug != "profil-a" {
			shop = shopB
		}
		lines := `{"lines":[{"variant_id":"` + variants[slug] + `","quantity":"1"}],` + extra + options(shop, "cash", way(extra))
		var quote struct {
			Revision string `json:"pricing_revision"`
		}
		must(json.Unmarshal([]byte(expect(c, "POST", "shop/"+slug+"/checkout/preview", "", lines+`}`, 200)), &quote))
		var out map[string]string
		must(json.Unmarshal([]byte(expect(c, "POST", "shop/"+slug+"/checkout", "order-"+strconv.Itoa(orders), lines+`,"pricing_revision":"`+quote.Revision+`"}`, 201)), &out))
		return out["order_id"]
	}
	const contactA = "shop/profil-a/me/contact"
	updateID := 100000
	hookID := func(id int, from, body string) {
		t.Helper()
		r := httptest.NewRequest("POST", "/api/v1/webhooks/telegram/9400", strings.NewReader(`{"update_id":`+strconv.Itoa(id)+`,"message":{"chat":{"id":`+from+`,"type":"private"},"from":{"id":`+from+`},`+body+`}}`))
		r.Header.Set("X-Telegram-Bot-Api-Secret-Token", "secret")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != 200 || w.Body.Len() != 0 {
			t.Fatalf("contact webhook %d %s", w.Code, w.Body)
		}
	}
	hook := func(from, body string) {
		updateID++
		hookID(updateID, from, body)
	}
	contact := func(owner, phone string) string {
		return `"contact":{"phone_number":"` + phone + `","first_name":"x","user_id":` + owner + `}`
	}

	// The first visit suggests the signed Telegram name and nothing else.
	ali := enter("7101", `,"first_name":"Ali","last_name":"Valiyev","username":"ali_v"`)
	if p := read(ali, "profil-a"); p.Saved || p.Name != "Ali Valiyev" || p.Username != "ali_v" || p.Phone != "" || !p.Can || len(p.Addresses) != 0 {
		t.Fatalf("first visit %+v", p)
	}
	for _, c := range []caller{{ali.cookie, "7102"}, {"profile-owner-profil-a", ""}, {"", "7101"}} {
		for _, call := range [][2]string{{"GET", "profile"}, {"DELETE", "profile"}, {"POST", "contact"}} {
			expect(c, call[0], "shop/profil-a/me/"+call[1], "", "{}", 401)
		}
	}
	for _, call := range [][2]string{{"DELETE", "profile"}, {"POST", "contact"}} {
		if w := send(ali, call[0], "shop/profil-a/me/"+call[1], "", "{}", "https://evil.example"); w.Code != 403 {
			t.Fatalf("foreign origin %s: %d", call[1], w.Code)
		}
	}
	expect(ali, "POST", contactA, "", `{"phone":"+998901112233"}`, 400, "INVALID_JSON")
	expect(ali, "GET", "shop/yo-q/me/profile", "", "", 404)

	// Without the choice the profile keeps no typed value.
	const own = `"name":"Ali aka","phone":"90 111 22 33"`
	order := place(ali, "profil-a", own+`,"delivery":{"address":"Chilonzor 9"}`)
	if p := read(ali, "profil-a"); p.Saved || p.Name != "Ali Valiyev" || p.Phone != "" || len(p.Addresses) != 0 {
		t.Fatalf("an order without the choice saved %+v", p)
	}
	if n := count(`SELECT count(*) FROM tezroq.customer_channels p JOIN tezroq.buyers b ON b.customer_id=p.customer_id WHERE b.telegram_id='7101'`); n != 0 {
		t.Fatalf("%d channels without the choice", n)
	}

	// The choice saves the contact. A typed phone is not verified.
	place(ali, "profil-a", own+`,"delivery":{"address":"Chilonzor 9"},"save":true`)
	p := read(ali, "profil-a")
	if !p.Saved || p.Name != "Ali aka" || p.Phone != "+998901112233" || p.Verified || len(p.Addresses) != 1 || p.Addresses[0].Address != "Chilonzor 9" {
		t.Fatalf("saved profile %+v", p)
	}
	// A new Telegram name or a removed username changes no saved value.
	ali = enter("7101", `,"first_name":"Boshqa"`)
	if p = read(ali, "profil-a"); p.Name != "Ali aka" || p.Username != "" {
		t.Fatalf("Telegram replaced a saved name: %+v", p)
	}
	// An order without the choice changes nothing. Pickup needs no address.
	place(ali, "profil-a", `"name":"Vaqtincha","phone":"901119999"`)
	// An order for another person keeps the owner, also with the choice.
	place(ali, "profil-a", own+`,"delivery":{"address":"Yunusobod 4"},"recipient":{"name":"Vali","phone":"901112244"},"save":true`)
	place(ali, "profil-a", own+`,"delivery":{"address":"Sergeli 1"},"save":true`)
	p = read(ali, "profil-a")
	if p.Name != "Ali aka" || p.Phone != "+998901112233" || len(p.Addresses) != 2 || p.Addresses[0].Address != "Sergeli 1" ||
		len(p.Recipients) != 1 || p.Recipients[0].Name != "Vali" || p.Recipients[0].Address != "Yunusobod 4" {
		t.Fatalf("repeat orders %+v", p)
	}
	for i := range 6 {
		place(ali, "profil-a", own+`,"delivery":{"address":"Uy `+strconv.Itoa(i)+`"},"save":true`)
		exec("UPDATE tezroq.orders SET status='cancelled' WHERE store_id=$1 AND id<>$2", shopA, order)
	}
	if p = read(ali, "profil-a"); len(p.Addresses) != 5 || p.Addresses[0].Address != "Uy 5" {
		t.Fatalf("old addresses stay: %+v", p.Addresses)
	}

	// The same account is a stranger in another store of the organization.
	if p = read(ali, "profil-b"); p.Saved || p.Name != "Boshqa" || p.Phone != "" || len(p.Addresses)+len(p.Recipients) != 0 {
		t.Fatalf("store B sees store A: %+v", p)
	}
	place(ali, "profil-b", `"name":"Ali B","phone":"935556677","save":true`)
	if p = read(ali, "profil-a"); p.Name != "Ali aka" || p.Phone != "+998901112233" {
		t.Fatalf("store B changed store A: %+v", p)
	}
	if n := count(`SELECT count(DISTINCT customer_id) FROM tezroq.buyers WHERE organization_id=$1 AND telegram_id='7101'`, org); n != 2 {
		t.Fatalf("%d profiles in two stores", n)
	}

	// Only a requested own contact of the sender counts.
	hook("7101", contact("7101", "998909998877"))
	if p = read(ali, "profil-a"); p.Shared != "" {
		t.Fatal("a contact without a request is kept")
	}
	expect(ali, "POST", contactA, "", `{}`, 200)
	hook("7101", contact("7102", "998900000001"))
	hook("7101", contact("0", "998900000001"))
	hook("7101", contact("7101", "998900000001")+`,"forward_origin":{"type":"user"}`)
	hook("7102", contact("7102", "998900000001"))
	hook("7101", contact("7101", "12"))
	if p = read(ali, "profil-a"); p.Shared != "" {
		t.Fatalf("a foreign contact is kept: %+v", p)
	}
	// A shared bot cannot infer which of two active storefront requests
	// the contact was intended for. Consume the update but save neither.
	expect(ali, "POST", "shop/profil-b/me/contact", "", `{}`, 200)
	hook("7101", contact("7101", "998909998877"))
	ambiguous := updateID
	if read(ali, "profil-a").Shared != "" || read(ali, "profil-b").Shared != "" {
		t.Fatal("ambiguous contact escaped to a store")
	}
	exec("UPDATE tezroq.contact_requests SET expires_at=now() WHERE store_id=$1", shopB)
	hookID(ambiguous, "7101", contact("7101", "998909998877"))
	if read(ali, "profil-a").Shared != "" {
		t.Fatal("a replay filled a later unambiguous request")
	}
	hook("7101", contact("7101", "998909998877"))
	p = read(ali, "profil-a")
	if p.Shared != "+998909998877" || p.Phone != "+998901112233" || read(ali, "profil-b").Shared != "" {
		t.Fatalf("shared contact %+v", p)
	}
	place(ali, "profil-a", `"name":"Ali aka","phone":"+998909998877","save":true`)
	if p = read(ali, "profil-a"); p.Phone != "+998909998877" || !p.Verified || p.Shared != "" {
		t.Fatalf("verified phone %+v", p)
	}
	place(ali, "profil-a", own+`,"save":true`)
	if p = read(ali, "profil-a"); p.Phone != "+998901112233" || p.Verified {
		t.Fatalf("a typed phone looks verified: %+v", p)
	}
	expect(ali, "POST", contactA, "", `{}`, 200)
	exec("UPDATE tezroq.contact_requests SET expires_at=now()")
	hook("7101", contact("7101", "998909998877"))
	if p = read(ali, "profil-a"); p.Shared != "" {
		t.Fatal("an old request took a contact")
	}
	exec("UPDATE tezroq.orders SET status='cancelled' WHERE store_id=$1 AND id<>$2", shopA, order)

	// Parallel first orders of one account make one profile.
	vali := enter("7102", `,"username":"no","first_name":"\u0000Vali\u202e\n"`)
	if p = read(vali, "profil-a"); p.Name != "Vali" {
		t.Fatalf("control characters stay in %q", p.Name)
	}
	var quote struct {
		Revision string `json:"pricing_revision"`
	}
	lines := `{"lines":[{"variant_id":"` + variants["profil-a"] + `","quantity":"1"}],"name":"Vali","phone":"901112255","save":true` + options(shopA, "cash", "pickup")
	must(json.Unmarshal([]byte(expect(vali, "POST", "shop/profil-a/checkout/preview", "", lines+`}`, 200)), &quote))
	replies := make(chan int, 2)
	for i := range 2 {
		go func() {
			replies <- send(vali, "POST", "shop/profil-a/checkout", "parallel-"+strconv.Itoa(i), lines+`,"pricing_revision":"`+quote.Revision+`"}`, origin).Code
		}()
	}
	if a, b := <-replies, <-replies; a != 201 || b != 201 {
		t.Fatalf("parallel orders %d %d", a, b)
	}
	if n := count(`SELECT count(*) FROM tezroq.buyers b JOIN tezroq.customer_orders h USING(customer_id) WHERE b.telegram_id='7102'`); n != 2 {
		t.Fatalf("parallel orders have %d links", n)
	}
	// A refused order saves nothing.
	expect(vali, "POST", "shop/profil-a/checkout", "refused", strings.Replace(lines, `"name":"Vali"`, `"name":"Yo‘q"`, 1)+`,"pricing_revision":"old"}`, 409, "PRICE_CHANGED")
	if p = read(vali, "profil-a"); p.Name != "Vali" {
		t.Fatalf("a refused order saved %+v", p)
	}

	// The confirmed point belongs to the order address and to a saved address.
	guli := enter("7104", "")
	const (
		contactG = `"name":"Guli","phone":"901113344"`
		pin      = `"location":{"lat":41.2856789012,"lng":69.2034,"source":"gps","accuracy":18.04,"confirmed":true}`
		moved    = `"location":{"lat":39.654,"lng":66.9597,"source":"manual","confirmed":true}`
		rough    = `"location":{"lat":40.1,"lng":67.8,"source":"gps","accuracy":900,"confirmed":true}`
	)
	deliver := func(address, point string) string {
		if point != "" {
			point = "," + point
		}
		return contactG + `,"delivery":{"address":"` + address + `"` + point + `}`
	}
	for _, bad := range []string{
		`{"lat":41.2,"lng":69.2,"source":"manual"}`, `{"lat":0,"lng":0,"source":"manual","confirmed":true}`, `{"lat":91,"lng":69.2,"source":"manual","confirmed":true}`,
		`{"lng":69.2,"source":"manual","confirmed":true}`, `{"lat":41.2,"lng":69.2,"source":"manual","accuracy":5,"confirmed":true}`,
	} {
		expect(guli, "POST", "shop/profil-a/checkout/preview", "", `{"lines":[{"variant_id":"`+variants["profil-a"]+`","quantity":"1"}],`+deliver("Uy", `"location":`+bad)+`}`, 422, "delivery.location")
	}
	for _, bad := range []string{`{"lat":1e999,"lng":69.2,"source":"manual","confirmed":true}`, `{"lat":41.2,"lng":69.2,"altitude":400,"source":"gps","confirmed":true}`} {
		expect(guli, "POST", "shop/profil-a/checkout/preview", "", `{"lines":[{"variant_id":"`+variants["profil-a"]+`","quantity":"1"}],`+deliver("Uy", `"location":`+bad)+`}`, 400, "INVALID_JSON")
	}
	type place4 struct {
		Status      string
		Lat, Lng    *float64
		Accuracy    *float64
		Source      string
		ConfirmedAt time.Time `json:"confirmed_at"`
	}
	at := func(c caller, path string) *place4 {
		t.Helper()
		var out struct{ Location *place4 }
		must(json.Unmarshal([]byte(expect(c, "GET", path, "", "", 200)), &out))
		return out.Location
	}
	saved := func() map[string]*place4 {
		t.Helper()
		var out struct {
			Addresses, Recipients []struct {
				Address  string
				Location *place4
			}
		}
		must(json.Unmarshal([]byte(expect(guli, "GET", "shop/profil-a/me/profile", "", "", 200)), &out))
		all := map[string]*place4{}
		for _, x := range append(out.Addresses, out.Recipients...) {
			all[x.Address] = x.Location
		}
		return all
	}
	is := func(p *place4, status string, lat float64) {
		t.Helper()
		if p == nil || p.Status != status || (lat == 0) != (p.Lat == nil) || lat != 0 && *p.Lat != lat {
			t.Fatalf("location %+v, want %s %v", p, status, lat)
		}
	}
	mine := "shop/profil-a/me/orders/"
	shopPath := "stores/" + shopA + "/"
	boss, clerkA := caller{cookie: "profile-owner-profil-a"}, caller{cookie: "profile-clerk-profil-a"}
	pinned := place(guli, "profil-a", deliver("Mavzu 1", pin))
	is(at(guli, mine+pinned), "confirmed", 41.285679)
	if p := at(guli, mine+pinned); *p.Accuracy != 18 || p.Source != "gps" || time.Since(p.ConfirmedAt) > time.Minute {
		t.Fatalf("point %+v", p)
	}
	if len(saved()) != 0 {
		t.Fatal("a point was saved without the choice")
	}
	is(at(guli, mine+place(guli, "profil-a", deliver("Mavzu 2", rough))), "approximate", 40.1)
	is(at(guli, mine+place(guli, "profil-a", deliver("Mavzu 3", ""))), "unconfirmed", 0)
	if at(guli, mine+place(guli, "profil-a", contactG)) != nil {
		t.Fatal("a pickup has a delivery point")
	}
	// The profile keeps the point with the address. The other person has the own one.
	place(guli, "profil-a", deliver("Mavzu 1", pin)+`,"save":true`)
	place(guli, "profil-a", deliver("Mavzu 1", "")+`,"save":true`)
	const other = `,"recipient":{"name":"Ona","phone":"901115566"},"save":true`
	place(guli, "profil-a", deliver("Vodiy 7", moved)+other)
	if all := saved(); len(all) != 2 || *all["Mavzu 1"].Lat != 41.285679 || *all["Vodiy 7"].Lat != 39.654 {
		t.Fatalf("saved points %+v", all)
	}
	// Another address of the same person drops the old point.
	place(guli, "profil-a", deliver("Vodiy 8", "")+other)
	if all := saved(); all["Vodiy 8"] != nil || all["Mavzu 1"] == nil {
		t.Fatalf("a stale point stays %+v", all)
	}
	if n := count(`SELECT count(*) FROM tezroq.buyers WHERE store_id=$1 AND telegram_id='7104'`, shopB); n != 0 {
		t.Fatal("the profile left its store")
	}

	// Only the staff that sees customers and the assigned courier read the point.
	is(at(boss, shopPath+"orders/"+pinned), "confirmed", 41.285679)
	exec("UPDATE tezroq.memberships SET role='admin' WHERE user_id=$1", clerk)
	is(at(clerkA, shopPath+"orders/"+pinned), "confirmed", 41.285679)
	expect(caller{cookie: "profile-owner-profil-b"}, "GET", shopPath+"orders/"+pinned, "", "", 404)
	expect(caller{cookie: "profile-owner-profil-b"}, "GET", "stores/"+shopB+"/orders/"+pinned, "", "", 404)
	exec("UPDATE tezroq.memberships SET role='warehouse' WHERE user_id=$1", clerk)
	if w := send(clerkA, "GET", shopPath+"orders/"+pinned, "", "", origin); w.Code == 200 && strings.Contains(w.Body.String(), "41.28") {
		t.Fatal("the warehouse sees the coordinates")
	}
	exec("UPDATE tezroq.memberships SET role='courier' WHERE user_id=$1", clerk)
	contactPath := shopPath + "deliveries/" + pinned + "/contact"
	expect(clerkA, "GET", contactPath, "", "", 404)
	change := func(action, key, body string, status int) {
		t.Helper()
		method := "PATCH"
		if action == "transitions" {
			method = "POST"
		}
		expect(boss, method, shopPath+"orders/"+pinned+"/"+action, key, body, status)
	}
	// A courier cannot read orders, so the assignment comes from the history.
	exec("UPDATE tezroq.order_history SET assignee=$1 WHERE order_id=$2", clerk, pinned)
	is(at(clerkA, contactPath), "confirmed", 41.285679)
	if strings.Contains(expect(clerkA, "GET", shopPath+"deliveries", "", "", 200, pinned), "41.28") {
		t.Fatal("the list contains the coordinates")
	}
	// A note, the same address and a repeated request keep the point.
	change("transitions", "note", `{"expected_version":1,"reason":"x","note":"x"}`, 200)
	change("address", "same", `{"expected_version":2,"address":"Mavzu 1","reason":"x"}`, 200)
	is(at(clerkA, contactPath), "confirmed", 41.285679)
	// A changed address without a new point is unconfirmed for the courier too.
	change("address", "text", `{"expected_version":3,"address":"Mavzu 1, uy 5","reason":"x"}`, 200)
	is(at(clerkA, contactPath), "unconfirmed", 0)
	is(at(guli, mine+pinned), "unconfirmed", 0)
	const again = `{"expected_version":4,"address":"Registon 1","reason":"x",` + moved + `}`
	change("address", "point", again, 200)
	change("address", "point", again, 200)
	change("address", "point", strings.Replace(again, "39.654", "39.7", 1), 409)
	change("address", "stale", again, 409)
	change("address", "wrong", `{"expected_version":5,"address":"x","reason":"x","location":{"lat":0,"lng":0,"source":"manual","confirmed":true}}`, 422)
	is(at(clerkA, contactPath), "confirmed", 39.654)
	if n := count(`SELECT count(*) FROM tezroq.order_history WHERE order_id=$1`, pinned); n != 5 {
		t.Fatalf("%d revisions", n)
	}
	if n := count(`SELECT count(*) FROM tezroq.orders WHERE id=$1 AND delivery_minor=100`, pinned); n != 1 {
		t.Fatal("the point changed the delivery fee")
	}
	if all := saved(); *all["Mavzu 1"].Lat != 41.285679 {
		t.Fatal("the order edit changed the profile")
	}
	// The database refuses a point that skipped the API.
	for _, bad := range []string{`{}`, `{"lat":0,"lng":0,"source":"manual","confirmed_at":"x"}`, `{"lat":41,"lng":190,"source":"gps","confirmed_at":"x"}`} {
		if _, err := admin.Exec(ctx, "UPDATE tezroq.order_history SET location=$1::jsonb WHERE order_id=$2 AND version=5", bad, pinned); err == nil {
			t.Fatalf("the database kept %s", bad)
		}
	}
	if n := count(`SELECT count(*) FROM tezroq.audit_log WHERE organization_id=$1 AND diff::text ~ '41[.]28|39[.]65'`, org) +
		count(`SELECT count(*) FROM tezroq.outbox WHERE organization_id=$1 AND outbox::text ~ '41[.]28|39[.]65'`, org); n != 0 {
		t.Fatal("the coordinates are in the audit or in an event")
	}
	expect(guli, "DELETE", "shop/profil-a/me/profile", "", "", 200)
	is(at(guli, mine+pinned), "confirmed", 39.654)
	if len(saved()) != 0 {
		t.Fatal("deleted points stay")
	}
	exec("UPDATE tezroq.memberships SET role='seller' WHERE user_id=$1", clerk)

	// The seller sees the profile of the own store only, without the Telegram ID.
	seller, sellerB, staff := caller{cookie: "profile-owner-profil-a"}, caller{cookie: "profile-owner-profil-b"}, caller{cookie: "profile-clerk-profil-a"}
	place(enter("7101", `,"first_name":"Ali","username":"ali_new"`), "profil-a", `"name":"Vaqtincha","phone":"901119999"`)
	var customerA, customerB string
	must(admin.QueryRow(ctx, `SELECT (SELECT customer_id::text FROM tezroq.buyers WHERE store_id=$1 AND telegram_id='7101'),(SELECT customer_id::text FROM tezroq.buyers WHERE store_id=$2 AND telegram_id='7101')`, shopA, shopB).Scan(&customerA, &customerB))
	cardA := "stores/" + shopA + "/customers/" + customerA
	for _, c := range []caller{seller, staff} {
		body := expect(c, "GET", cardA, "", "", 200, `"username":"ali_new"`, `"verified":false`, "+998901112233", "Uy 5", `"saved":true`, `"display_name":"Ali aka"`)
		if strings.Contains(body, "7101") || strings.Contains(body, "Vali") || strings.Contains(body, "935556677") {
			t.Fatalf("the card shows too much: %s", body)
		}
	}
	expect(seller, "GET", cardA+"/orders", "", "", 200, order, `"created_at"`)
	expect(seller, "GET", "stores/"+shopA+"/customers/"+customerB, "", "", 404)
	expect(sellerB, "GET", "stores/"+shopB+"/customers/"+customerA, "", "", 404)
	expect(sellerB, "GET", cardA, "", "", 404)
	expect(sellerB, "DELETE", cardA+"/profile", "", "", 404)
	expect(staff, "DELETE", cardA+"/profile", "", "", 403)
	expect(ali, "GET", cardA, "", "", 401)
	exec("UPDATE tezroq.memberships SET role='warehouse' WHERE user_id=$1", clerk)
	expect(staff, "GET", cardA, "", "", 403)

	// The buyer deletes the saved data. The orders keep their own copy.
	expect(ali, "DELETE", "shop/profil-a/me/profile", "", "", 200, `"saved":false`)
	if p = read(ali, "profil-a"); p.Saved || p.Phone != "" || p.Name != "Boshqa" || len(p.Addresses)+len(p.Recipients) != 0 {
		t.Fatalf("deleted profile %+v", p)
	}
	expect(seller, "GET", cardA, "", "", 200, `"saved":false`, `"phones":[]`, `"addresses":[]`)
	expect(seller, "GET", "stores/"+shopA+"/orders/"+order, "", "", 200, "Ali aka, +998901112233", "Chilonzor 9")
	expect(ali, "GET", "shop/profil-a/me/orders/"+order, "", "", 200, "Chilonzor 9")
	if p = read(ali, "profil-b"); p.Name != "Ali B" {
		t.Fatalf("store B lost its profile: %+v", p)
	}
	expect(sellerB, "DELETE", "stores/"+shopB+"/customers/"+customerB+"/profile", "", "", 200)
	if p = read(ali, "profil-b"); p.Saved || p.Phone != "" {
		t.Fatalf("the seller did not delete %+v", p)
	}
	expect(enter("7103", ""), "DELETE", "shop/profil-a/me/profile", "", "", 200)

	// The audit names the actor and never contains the data.
	if n := count(`SELECT count(*) FROM tezroq.audit_log WHERE resource='checkout_profile' AND resource_id=$1 AND action='DELETE' AND actor_id=$2 AND diff='{}'`, customerB, owner); n != 1 {
		t.Fatalf("%d audit rows of the seller", n)
	}
	if n := count(`SELECT count(*) FROM tezroq.audit_log a JOIN tezroq.buyers b ON b.user_id=a.actor_id WHERE a.resource_id=$1 AND a.action='DELETE'`, customerA); n != 1 {
		t.Fatalf("%d audit rows of the buyer", n)
	}
	if n := count(`SELECT count(*) FROM tezroq.audit_log WHERE organization_id=$1 AND diff::text ~ '99890|Chilonzor|Ali'`, org); n != 0 {
		t.Fatalf("%d audit rows contain contacts", n)
	}
	if n := count(`SELECT count(*) FROM tezroq.consents c JOIN tezroq.buyers b USING(customer_id) WHERE purpose='marketing' AND b.organization_id=$1`, org); n != 0 {
		t.Fatal("saving gave a marketing consent")
	}

	// Without a webhook of the shared bot only the typed phone works.
	stores.Bot = 0
	router = chi.NewRouter()
	cart.Register(router, stores)
	if read(ali, "profil-a").Can {
		t.Fatal("a contact is possible without a webhook")
	}
	expect(ali, "POST", contactA, "", `{}`, 409, "CONTACT_UNAVAILABLE")
}

// TestProfileMigration splits one shared profile by store and refuses unsafe rollback.
func TestProfileMigration(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL for a disposable PostgreSQL cluster")
	}
	const (
		org    = "10000000-0000-4000-8000-0000000000f9"
		shopA  = "20000000-0000-4000-8000-0000000000fa"
		shopB  = "20000000-0000-4000-8000-0000000000fb"
		branch = "d0000000-0000-4000-8000-0000000000f9"
		user   = "30000000-0000-4000-8000-0000000000f9"
	)
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	root, err := pgx.Connect(ctx, dsn)
	must(err)
	defer root.Close(ctx)
	name := fmt.Sprintf("profiles_%d", time.Now().UnixNano())
	must(execOK(root.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate")))
	defer func() { _, _ = root.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)") }()
	u, err := url.Parse(dsn)
	must(err)
	u.Path = "/" + name
	admin, err := pgx.Connect(ctx, u.String())
	must(err)
	defer admin.Close(ctx)
	u.User = url.User(Migrator)
	pool, err := Open(ctx, u.String(), Migrator, "1", 2*time.Second)
	must(err)
	defer pool.Close()
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	files, err := fs.Sub(migrations, "migrations")
	must(err)
	p, err := goose.NewProvider(goose.DialectPostgres, db, files)
	must(err)
	_, err = p.UpTo(ctx, 69)
	must(err)
	exec := func(sql string, args ...any) {
		t.Helper()
		must(execOK(admin.Exec(ctx, sql, args...)))
	}
	exec("INSERT INTO tezroq.users(id) VALUES ($1)", user)
	exec("INSERT INTO tezroq.organizations(id,name) VALUES ($1,'x')", org)
	exec(`WITH c AS (INSERT INTO tezroq.customers(organization_id,display_name,source) VALUES ($1,'Ali','telegram') RETURNING id),
 p AS (INSERT INTO tezroq.customer_channels SELECT $1,id,'phone','+998901112233' FROM c)
 INSERT INTO tezroq.buyers(organization_id,telegram_id,user_id,customer_id) SELECT $1,'42',$2,id FROM c`, org, user)
	for i, shop := range []string{shopA, shopB} {
		exec("INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,'x',$3)", org, shop, "split-"+strconv.Itoa(i))
		exec("INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'x')", org, shop, branch)
		h := sha256.Sum256([]byte(shop))
		exec("INSERT INTO tezroq.reservations(organization_id,store_id,id,actor_id,batch_hash,expires_at,status) VALUES ($1,$2,$2,$3,$4,now(),'confirmed')", org, shop, user, h[:])
		exec(`INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total,branch_id)
 VALUES ($1,$2,$2,$3,$5,$4,$2,$6,'UZS',0,$7)`, org, shop, user, h[:], "split-"+strconv.Itoa(i), "contact-"+strconv.Itoa(i), branch)
		exec("INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason,created_at) VALUES ($1,$2,$2,1,$3,'pending','x',now()+$4*interval '1 second')", org, shop, user, i)
		exec("INSERT INTO tezroq.customer_orders(organization_id,store_id,order_id,customer_id) SELECT $1,$2,$2,customer_id FROM tezroq.buyers", org, shop)
	}
	_, err = p.UpTo(ctx, 71)
	must(err)
	state := func() string {
		t.Helper()
		var out string
		must(admin.QueryRow(ctx, `SELECT string_agg(c.display_name||':'||p.value,' ' ORDER BY h.store_id) FROM tezroq.customer_orders h
 JOIN tezroq.buyers b ON b.customer_id=h.customer_id JOIN tezroq.customers c ON c.id=h.customer_id JOIN tezroq.customer_channels p ON p.customer_id=c.id`).Scan(&out))
		return out
	}
	if got := state(); got != "Ali:+998901112233 contact-1:contact-1" {
		t.Fatalf("split profiles: %s", got)
	}
	var rows int
	must(admin.QueryRow(ctx, "SELECT count(*) FROM tezroq.buyers WHERE telegram_id='42' AND user_id=$1", user).Scan(&rows))
	if rows != 2 {
		t.Fatalf("%d buyers after Up", rows)
	}
	// Legacy order contact must not count as explicit checkout-profile consent.
	var kept string
	must(admin.QueryRow(ctx, "SELECT customer_id::text FROM tezroq.buyers WHERE organization_id=$1 AND store_id=$2 AND telegram_id='42'", org, shopA).Scan(&kept))
	must(pgx.BeginFunc(ctx, admin, func(tx pgx.Tx) error {
		saved, err := customer.Load(ctx, tx, org, kept)
		if err == nil && (saved.Held || saved.Phone != "") {
			t.Error("legacy contact returned without consent")
		}
		return err
	}))
	checkRowSecurity(t, pool)
	// The API of the previous release sends no store. Its context names it.
	exec("INSERT INTO tezroq.users(id) VALUES ($1)", shopA)
	must(pgx.BeginFunc(ctx, admin, func(tx pgx.Tx) error {
		return execOK(tx.Exec(ctx, `WITH s AS (SELECT set_config('app.store_id',$2,true) v), c AS (INSERT INTO tezroq.customers(organization_id,display_name,source) SELECT $1::uuid,'old','telegram' FROM s WHERE v<>'' RETURNING id)
 INSERT INTO tezroq.buyers(organization_id,telegram_id,user_id,customer_id) SELECT $1::uuid,'43',$2::uuid,id FROM c`, org, shopA))
	}))
	// A confirmed point stops a rollback, and the refusal keeps the row security.
	const point = `{"lat":41.3,"lng":69.2,"source":"manual","confirmed_at":"2026-12-24T10:00:00Z"}`
	exec("UPDATE tezroq.order_history SET location=$1::jsonb WHERE order_id=$2", point, shopA)
	if _, err = p.DownTo(ctx, 70); err == nil || !strings.Contains(err.Error(), "refusing to roll back confirmed delivery locations") {
		t.Fatalf("unsafe Down: %v", err)
	}
	checkRowSecurity(t, pool)
	exec("UPDATE tezroq.order_history SET location=NULL")
	// An old order phone is not an opt-in, and an attempted rollback
	// must preserve both store-scoped profiles and their order links.
	if _, err = p.DownTo(ctx, 69); err == nil || !strings.Contains(err.Error(), "refusing to roll back populated buyer profiles") {
		t.Fatalf("unsafe Down: %v", err)
	}
	if got := state(); got != "Ali:+998901112233 contact-1:contact-1" {
		t.Fatalf("after refused Down: %s", got)
	}
}
