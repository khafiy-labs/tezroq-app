package database

import (
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	urlpkg "net/url"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/platform/onboarding"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

func checkOnboarding(t *testing.T, p *pgxpool.Pool, url string) {
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	for _, account := range []string{"alpha", "beta", "gamma"} {
		digest := sha256.Sum256([]byte("onboarding-" + account))
		if _, err = admin.Exec(ctx, "INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES($1,'email',$2)", digest[:], "onboarding-"+account+"@example.org"); err != nil {
			t.Fatal(err)
		}
	}
	router := chi.NewRouter()
	stores := store.Handler{DB: p, Origin: platOrigin}
	stores.Register(router)
	router.Post("/api/v1/organizations", organization.Create(p, platOrigin))
	onboarding.Register(router, stores, "example.org", "admin.example.org", true)
	send := func(who, method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		r.Header.Set("Origin", platOrigin)
		r.AddCookie(&http.Cookie{Name: "__Host-session", Value: "onboarding-" + who})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	call := func(who, method, path, body string, want int, piece string) string {
		t.Helper()
		w := send(who, method, path, body)
		if w.Code != want || piece != "" && !strings.Contains(w.Body.String(), piece) {
			t.Fatalf("%s %s %s: %d want %d %s: %s", who, method, path, w.Code, want, piece, w.Body.String())
		}
		return w.Body.String()
	}
	ids := map[string]string{}
	for _, who := range []string{"alpha", "beta", "gamma"} {
		var created struct {
			Store string `json:"store_id"`
		}
		if err := json.Unmarshal([]byte(call(who, "POST", "organizations", `{"name":"O‘zbek Atlas","industry":"clothing"}`, 201, "")), &created); err != nil || created.Store == "" {
			t.Fatal("store missing", err)
		}
		ids[who] = created.Store
	}
	path := func(who string) string { return "stores/" + ids[who] + "/onboarding" }
	call("alpha", "GET", path("alpha"), "", 200, `"suggested":"ozbek-atlas"`)
	call("alpha", "GET", path("alpha")+"?name="+urlpkg.QueryEscape("Новый магазин"), "", 200, `"suggested":"novyy-magazin"`)
	call("alpha", "GET", path("alpha")+"?name="+strings.Repeat("a", 121), "", 422, "INVALID_SETTING")
	call("alpha", "GET", path("alpha")+"?name="+urlpkg.QueryEscape("Новый магазин")+"&slug=admin", "", 200, `"alternatives":["novyy-magazin"`)
	call("alpha", "GET", path("alpha"), "", 200, `"suggested":"ozbek-atlas"`)

	call("alpha", "GET", path("beta"), "", 404, "STORE_NOT_FOUND")
	call("alpha", "POST", path("alpha"), `{"action":"claim","slug":"admin"}`, 422, "ADDRESS_INVALID")
	call("alpha", "POST", path("alpha"), `{"action":"claim","slug":"ўзбек"}`, 422, "ADDRESS_INVALID")
	call("alpha", "GET", path("alpha")+"?slug=atlas-onboarding", "", 200, `"available":true`)
	call("alpha", "POST", path("alpha"), `{"action":"skip"}`, 409, "ADDRESS_REQUIRED")
	// A released old address never becomes available through legacy settings.
	call("gamma", "PATCH", "store", `{"slug":"former-onboarding"}`, 200, "former-onboarding")
	call("gamma", "PATCH", "store", `{"slug":"current-onboarding"}`, 200, "current-onboarding")
	call("beta", "GET", path("beta")+"?slug=former-onboarding", "", 200, `"available":false`)
	call("beta", "POST", path("beta"), `{"action":"claim","slug":"former-onboarding"}`, 409, "ADDRESS_TAKEN")
	// Two different active store sessions fight for exactly the same global name.
	var wg sync.WaitGroup
	results := make(chan struct {
		who    string
		status int
		body   string
	}, 2)
	for _, who := range []string{"alpha", "beta"} {
		wg.Add(1)
		go func(who string) {
			defer wg.Done()
			w := send(who, "POST", path(who), `{"action":"claim","slug":"atlas-onboarding"}`)
			results <- struct {
				who    string
				status int
				body   string
			}{who, w.Code, w.Body.String()}
		}(who)
	}
	wg.Wait()
	close(results)
	winner, loser := "", ""
	for r := range results {
		switch r.status {
		case 200:
			winner = r.who
		case 409:
			if !strings.Contains(r.body, "ADDRESS_TAKEN") {
				t.Fatal(r.body)
			}
			loser = r.who
		default:
			t.Fatalf("unexpected claim: %+v", r)
		}
	}
	if winner == "" || loser == "" {
		t.Fatal("expected a single winner")
	}
	call(winner, "GET", path(winner), "", 200, `"address_set":true`)
	call(loser, "GET", path(loser), "", 200, `"address_set":false`)
	call(winner, "POST", path(winner), `{"action":"claim","slug":"atlas-onboarding"}`, 200, `"address_set":true`)
	call(winner, "PATCH", "store", `{"slug":"some-other-name"}`, 409, "ADDRESS_LOCKED")
	call(winner, "POST", path(winner), `{"action":"finish"}`, 409, "BOT_NOT_READY")
	call(winner, "POST", path(winner), `{"action":"skip"}`, 200, `"skipped":true`)
	call(winner, "GET", path(winner), "", 200, `"complete":true`)
	req := httptest.NewRequest("GET", "https://atlas-onboarding.example.org/", nil)
	w := httptest.NewRecorder()
	onboarding.PublicHosts(router, p, "example.org", "https://admin.example.org", true).ServeHTTP(w, req)
	if w.Code != 404 {
		t.Fatal("draft address public", w.Code)
	}
	// A real DB lookup in the fake shop must require an open state AND ready
	// bot, not just a name. No provider requests are made.
	var org, actor string
	if err := admin.QueryRow(ctx, "SELECT organization_id::text,user_id::text FROM tezroq.memberships WHERE store_id=$1 AND role='owner'", ids[winner]).Scan(&org, &actor); err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := admin.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO tezroq.store_bots(organization_id,store_id,bot_id,username,token_cipher,menu_text,synced_at,pending) VALUES($1,$2,987654321,'atlas_onboarding_bot',decode('00','hex'),'Open',now(),ARRAY['menu'])", org, ids[winner])
	exec("INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id) VALUES($1,$2,1,'inquiries_only',$3)", org, ids[winner], actor)
	hit := func(host, path string, enabled bool, want int, location string) {
		t.Helper()
		r := httptest.NewRequest("GET", "https://"+host+path, nil)
		r.Header.Set("X-Forwarded-Host", "admin.example.org")
		r.AddCookie(&http.Cookie{Name: "__Host-session", Value: "irrelevant"})
		w := httptest.NewRecorder()
		onboarding.PublicHosts(router, p, "example.org", "https://admin.example.org", enabled).ServeHTTP(w, r)
		if w.Code != want || w.Header().Get("Location") != location || w.Header().Get("Set-Cookie") != "" {
			t.Fatalf("wildcard %s%s: %d %q", host, path, w.Code, w.Header().Get("Location"))
		}
	}
	hit("atlas-onboarding.example.org", "/", true, 404, "")
	exec("UPDATE tezroq.store_bots SET pending='{}' WHERE store_id=$1", ids[winner])
	hit("atlas-onboarding.example.org", "/?startapp=someone-else", true, 302, "https://t.me/atlas_onboarding_bot")
	hit("atlas-onboarding.example.org", "/app/", true, 404, "")
	hit("atlas-onboarding.example.org", "/", false, 404, "")
	exec("INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id) VALUES($1,$2,2,'paused',$3)", org, ids[winner], actor)
	hit("atlas-onboarding.example.org", "/", true, 404, "")
	// Registry has no API read grant, even as a seller.
	if _, err = p.Exec(ctx, "SELECT * FROM tezroq.store_address_history"); err == nil {
		t.Fatal("runtime exposed global registry")
	}
}
