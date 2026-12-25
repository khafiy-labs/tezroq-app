package database

import (
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/setup"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// checkSetup covers B01, B02 and B03 of docs/product.md on the server. "name"
// and "name/2" are two devices of one owner.
func checkSetup(t *testing.T, p *pgxpool.Pool, url string) {
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot inspect disposable database")
	}
	defer admin.Close(ctx)
	text := func(sql string, args ...any) (out string) {
		t.Helper()
		if err := admin.QueryRow(ctx, sql, args...).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	mail := func(user string) string { return "setup-" + user + "@example.org" }
	for _, user := range []string{"baker", "carpenter", "florist", "tailor", "clerk"} {
		for _, device := range []string{user, user + "/2"} {
			sum := sha256.Sum256([]byte("setup-" + device))
			if _, err := admin.Exec(ctx, "INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email',$2)", sum[:], mail(user)); err != nil {
				t.Fatal(err)
			}
		}
	}
	stores := store.Handler{DB: p, Origin: platOrigin}
	router := chi.NewRouter()
	router.Use(middleware.RequestID)
	stores.Register(router)
	policy.Register(router, stores, true)
	setup.Register(router, stores, false)
	cart.Register(router, stores)
	catalog.Register(router, stores)
	router.Post("/api/v1/organizations", organization.Create(p, platOrigin))
	send := func(device, method, path, body, key string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		req.Header.Set("Origin", platOrigin)
		req.Header.Set("Idempotency-Key", key)
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "setup-" + device})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	call := func(device, method, path, body string, want int, contains ...string) string {
		t.Helper()
		w := send(device, method, path, body, "")
		if w.Code != want {
			t.Fatalf("%s %s as %s: got %d want %d: %s", method, path, device, w.Code, want, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("%s %s as %s: missing %s in %s", method, path, device, part, w.Body)
			}
		}
		return w.Body.String()
	}
	type draft struct {
		Version   int64          `json:"version"`
		Answers   map[string]any `json:"answers"`
		Completed *string        `json:"completed_at"`
	}
	parse := func(body string) (d draft) {
		t.Helper()
		if err := json.Unmarshal([]byte(body), &d); err != nil {
			t.Fatal(err)
		}
		return d
	}
	// create returns the path of the setup and the ID of the new store.
	create := func(device, body string, want int) (string, string) {
		t.Helper()
		var s struct {
			ID string `json:"store_id"`
		}
		if err := json.Unmarshal([]byte(call(device, "POST", "organizations", body, want)), &s); err != nil || s.ID == "" {
			t.Fatal("no store", err)
		}
		return "stores/" + s.ID + "/setup", s.ID
	}
	path := func(device, shop string) string {
		t.Helper()
		var out struct {
			Active *struct {
				Terms policy.Terms `json:"terms"`
			} `json:"active"`
			Draft *struct {
				Terms policy.Terms `json:"terms"`
			} `json:"draft"`
		}
		if err := json.Unmarshal([]byte(call(device, "GET", "stores/"+shop+"/sales-policy", "", 200)), &out); err != nil {
			t.Fatal(err)
		}
		describe := func(state string, terms policy.Terms) string {
			if terms.Consultation {
				return state + " " + terms.Path + " with questions"
			}
			return state + " " + terms.Path
		}
		switch {
		case out.Active != nil && out.Draft == nil:
			return describe("active", out.Active.Terms)
		case out.Active == nil && out.Draft != nil:
			return describe("draft", out.Draft.Terms)
		}
		return "none"
	}

	// The phone stops after the second screen, and the computer continues.
	call("baker", "POST", "organizations", `{"name":"Rayhon Cakes","industry":"bank"}`, 422, "INVALID_INDUSTRY")
	seat, shop := create("baker", `{"name":"Rayhon Cakes","industry":"confectionery"}`, 201)
	call("baker", "GET", "stores", "", 200, `"setup":"pending"`)
	call("baker", "PUT", seat, `{"expected_version":1,"answers":{"industry":"confectionery","preparation":"ready"}}`, 200, `"version":2`)
	if again, id := create("baker/2", `{"name":"Boshqa nom","industry":"other"}`, 200); again != seat || id != shop {
		t.Fatal("another device opened another store")
	}
	call("baker/2", "GET", "stores", "", 200, `"setup":"pending"`, `"name":"Rayhon Cakes"`)
	d := parse(call("baker/2", "GET", seat, "", 200))
	if d.Version != 2 || d.Completed != nil || !reflect.DeepEqual(d.Answers, map[string]any{"industry": "confectionery", "preparation": "ready"}) {
		t.Fatalf("the computer got %+v", d)
	}

	// A repeated request changes nothing, and an old version overwrites nothing.
	call("baker", "PUT", seat, `{"expected_version":1,"answers":{"industry":"confectionery","preparation":"ready"}}`, 200, `"version":2`)
	call("baker", "PUT", seat, `{"expected_version":1,"answers":{"industry":"other"}}`, 409, "STALE_SETUP")
	call("baker", "PUT", seat, `{"expected_version":2,"answers":{"purchase":"gift"}}`, 422, `"purchase"`)
	call("baker", "PUT", seat, `{"expected_version":2,"answers":{"phone":"1"}}`, 400, "INVALID_JSON")
	call("baker", "PUT", seat, `{"answers":{}}`, 422, "expected_version")
	call("baker", "PUT", seat, `{"expected_version":2}`, 422, "answers")
	call("baker", "POST", seat+"/finish", `{"expected_version":2}`, 422, "SETUP_INCOMPLETE", `"purchase"`)

	// The confectioner sells ready products, so nothing asks for a date or an advance.
	call("baker/2", "PUT", seat, `{"expected_version":2,"answers":{"industry":"confectionery","preparation":"ready","purchase":"self"}}`, 200, `"version":3`)
	call("baker", "POST", seat+"/finish", `{"expected_version":2}`, 409, "STALE_SETUP")
	call("baker", "POST", seat+"/finish", `{"expected_version":3}`, 200, `"completed_at":"`)
	call("baker/2", "POST", seat+"/finish", `{"expected_version":3}`, 200, `"completed_at":"`)
	call("baker", "PUT", seat, `{"expected_version":3,"answers":{"industry":"other"}}`, 422, "SETUP_INCOMPLETE")
	call("baker", "GET", "stores", "", 200, `"setup":"done"`)
	if got := path("baker", shop); got != "draft direct" {
		t.Fatalf("policy of the confectioner: %s", got)
	}
	if n := text(`SELECT count(*)::text FROM tezroq.sales_policies WHERE store_id=$1`, shop); n != "1" {
		t.Fatalf("%s policies after a repeated finish", n)
	}
	settings := call("baker", "GET", "stores/"+shop+"/settings", "", 200, `"open":false`)
	for _, part := range []string{`"prepayment":{`, `"made_to_order":true`} {
		if strings.Contains(settings, part) {
			t.Fatalf("the setup selected %s", part)
		}
	}

	// The new store is closed for buyers, and its slug opens no second path.
	slug := text(`SELECT slug FROM tezroq.stores WHERE id=$1`, shop)
	call("baker", "GET", "shop/"+slug, "", 200, `"open":false`)

	checkOpening(t, router, "baker", shop, slug, func(sql string) {
		t.Helper()
		if _, err := admin.Exec(ctx, sql, shop); err != nil {
			t.Fatal(err)
		}
	}, call, func(path, body string, want int, contains ...string) {
		t.Helper()
		match := parseVersion(t, call("baker", "GET", path, "", 200))
		req := httptest.NewRequest("PATCH", "/api/v1/"+path, strings.NewReader(body))
		req.Header.Set("Origin", platOrigin)
		req.Header.Set("If-Match", match)
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "setup-baker"})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("PATCH %s %s: got %d want %d: %s", path, body, w.Code, want, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("PATCH %s: missing %s in %s", path, part, w.Body)
			}
		}
	})

	// The event test counts the pending events of the whole database.
	if _, err := admin.Exec(ctx, `DELETE FROM tezroq.outbox WHERE store_id=$1`, shop); err != nil {
		t.Fatal(err)
	}

	// A new industry keeps each selected answer.
	seat, shop = create("florist", `{"name":"Gulzor","industry":"clothing"}`, 201)
	call("florist", "PUT", seat, `{"expected_version":1,"answers":{"industry":"clothing","preparation":"both","variants":true,"date":false}}`, 200)
	d = parse(call("florist", "PUT", seat, `{"expected_version":2,"answers":{"industry":"flowers","preparation":"both","variants":true,"date":false,"purchase":"both"}}`, 200))
	if d.Answers["variants"] != true || d.Answers["date"] != false || d.Answers["industry"] != "flowers" {
		t.Fatalf("a new industry changed the answers: %+v", d.Answers)
	}
	call("florist", "POST", seat+"/finish", `{"expected_version":3}`, 200)
	if got := path("florist", shop); got != "draft direct with questions" {
		t.Fatalf("policy of the florist: %s", got)
	}

	// A quote store takes no direct order, also when the owner opens it.
	seat, shop = create("carpenter", `{"name":"Usta"}`, 201)
	call("carpenter", "PUT", seat, `{"expected_version":1,"answers":{"industry":"furniture","preparation":"made","purchase":"quote"}}`, 200)
	call("carpenter", "POST", seat+"/finish", `{"expected_version":2}`, 200)
	if got := path("carpenter", shop); got != "active quote with questions" {
		t.Fatalf("policy of the carpenter: %s", got)
	}

	// The finish keeps terms that the owner saved before it.
	seat, shop = create("tailor", `{"name":"Atelye","industry":"clothing"}`, 201)
	call("tailor", "PUT", "stores/"+shop+"/sales-policy/draft", `{"expected_version":0,"terms":{"path":"direct","pickup":true}}`, 200)
	call("tailor", "PUT", seat, `{"expected_version":1,"answers":{"industry":"clothing","preparation":"ready","purchase":"quote"}}`, 200)
	call("tailor", "POST", seat+"/finish", `{"expected_version":2}`, 200)
	if got := path("tailor", shop); got != "draft direct" {
		t.Fatalf("the finish changed the terms to %s", got)
	}

	// Parallel answers from two devices save one version.
	seat, shop = create("clerk", `{"name":"Parallel"}`, 201)
	create("clerk/2", `{"name":"Parallel"}`, 200)
	codes := make(chan int, 2)
	for device, value := range map[string]string{"clerk": "ready", "clerk/2": "made"} {
		go func() {
			codes <- send(device, "PUT", seat, `{"expected_version":1,"answers":{"preparation":"`+value+`"}}`, "").Code
		}()
	}
	if a, b := <-codes, <-codes; min(a, b) != 200 || max(a, b) != 409 {
		t.Fatalf("parallel answers: %d and %d", a, b)
	}

	// Another tenant cannot read or change the answers, and a store that is
	// older than the setup has none.
	call("baker", "GET", seat, "", 404)
	call("baker", "PUT", seat, `{"expected_version":2,"answers":{}}`, 404)
	if n := text(`SELECT count(*)::text FROM tezroq.audit_log WHERE store_id=$1 AND resource='store_setups'`, shop); n != "2" {
		t.Fatalf("%s audit entries", n)
	}
	if _, err := admin.Exec(ctx, `DELETE FROM tezroq.store_setups WHERE store_id=$1`, shop); err != nil {
		t.Fatal(err)
	}
	call("clerk", "GET", seat, "", 404)
	// A closed store without a setup was never a draft, so it stays public.
	slug = text(`SELECT slug FROM tezroq.stores WHERE id=$1`, shop)
	call("nobody", "GET", "shop/"+slug, "", 200, `"open":false`, `"state":"paused"`)
	call("nobody", "GET", "shop/"+slug+"/products", "", 200, `"items":[]`)
	if strings.Contains(call("clerk", "GET", "stores", "", 200), `"setup"`) {
		t.Fatal("an older store asks for the setup")
	}
	// An employee cannot answer for the owner.
	sum := sha256.Sum256([]byte("setup-baker"))
	for sql, args := range map[string][]any{
		`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role)
 SELECT s.organization_id,s.id,u.id,'seller' FROM tezroq.stores s,tezroq.users u WHERE s.id=$1 AND u.email=$2`: {shop, mail("baker")},
		`UPDATE tezroq.sessions SET (organization_id,store_id)=(SELECT organization_id,id FROM tezroq.stores WHERE id=$1) WHERE digest=$2`: {shop, sum[:]},
	} {
		if _, err := admin.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	call("baker", "GET", seat, "", 403)
	call("baker", "PUT", seat, `{"expected_version":1,"answers":{}}`, 403)
}
