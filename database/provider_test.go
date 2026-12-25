package database

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type fakeProvider map[string]login.Identity

func (f fakeProvider) URL(state, nonce, verifier string) string {
	return "https://provider.example/auth?" + url.Values{"state": {state}, "nonce": {nonce}, "verifier": {verifier}}.Encode()
}

func (f fakeProvider) Identity(_ context.Context, code, nonce, verifier string) (login.Identity, error) {
	id, ok := f[code]
	if !ok || nonce == "" || len(verifier) < 43 {
		return id, errors.New("rejected")
	}
	return id, nil
}

func checkProviders(t *testing.T, p *pgxpool.Pool, dsn string) {
	admin, err := pgx.Connect(t.Context(), dsn)
	if err != nil {
		t.Fatal("cannot inspect disposable database")
	}
	defer admin.Close(t.Context())
	const origin = "https://example.org"
	link := ""
	s := login.Service{DB: p, Origin: origin, Admin: "/admin/", Address: integrations.Address,
		Send: func(_, v string) error { link = v; return nil },
		Providers: map[string]login.Provider{
			"google": fakeProvider{
				"owner":    {Subject: "g1", Email: "provider-owner@example.org"},
				"other":    {Subject: "g2", Email: "provider-owner@example.org"},
				"unproven": {Subject: "g3"},
				"late":     {Subject: "g4", Email: "provider-late@example.org"},
			},
			"telegram": fakeProvider{
				"solo":  {Subject: "t1", Name: "Aziza"},
				"trial": {Subject: "t2", Name: "Trial"},
				"late":  {Subject: "t3", Name: "Late"},
			},
		}}
	r := chi.NewRouter()
	s.Register(r)
	r.Post("/api/v1/organizations", organization.Create(p, origin))
	store.Handler{DB: p, Origin: origin}.Register(r)

	peer := 0
	do := func(method, path, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		// Each request uses its own address, so the request limit stays out of this test.
		peer++
		req.RemoteAddr = "127.0.0.1:1"
		req.Header.Set("X-Forwarded-For", fmt.Sprintf("2001:db8::%x", peer))
		req.Header.Set("Content-Type", "application/json")
		if method != "GET" {
			req.Header.Set("Origin", origin)
		}
		for _, c := range cookies {
			if c != nil {
				req.AddCookie(c)
			}
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	cookie := func(w *httptest.ResponseRecorder, name string) *http.Cookie {
		for _, c := range w.Result().Cookies() {
			if c.Name == name && c.MaxAge > 0 {
				if !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteLaxMode || c.Path != "/" {
					t.Fatal("cookie attributes")
				}
				return c
			}
		}
		return nil
	}
	// run finishes one flow and returns the new session, if any.
	run := func(provider, code, failure string, session *http.Cookie) *http.Cookie {
		t.Helper()
		body := "{}"
		if session != nil {
			body = `{"link":true}`
		}
		w := do("POST", "/api/v1/auth/"+provider+"/start", body, session)
		var out struct{ URL string }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &out) != nil {
			t.Fatalf("start %d", w.Code)
		}
		target, _ := url.Parse(out.URL)
		// The API has no return address, so a foreign one in the request changes nothing.
		const foreign = "&next=%2F%2Fevil.example&return=https%3A%2F%2Fevil.example&redirect_uri=%2F%5Cevil.example"
		w = do("GET", "/api/v1/auth/"+provider+"/callback?code="+code+"&state="+target.Query().Get("state")+foreign, "", cookie(w, "__Host-login"), session)
		want := origin + "/admin/sign-in"
		if failure != "" {
			want += "?error=" + failure
		}
		if w.Code != 303 || w.Header().Get("Location") != want {
			t.Fatalf("%s %s got %d %s", provider, code, w.Code, w.Header().Get("Location"))
		}
		created := cookie(w, "__Host-session")
		if (created != nil) != (failure == "" && session == nil) {
			t.Fatalf("%s %s session", provider, code)
		}
		return created
	}
	expect := func(want int, method, path, body string, session *http.Cookie) string {
		t.Helper()
		w := do(method, path, body, session)
		if w.Code != want {
			t.Fatalf("%s %s got %d want %d: %s", method, path, w.Code, want, w.Body)
		}
		return w.Body.String()
	}
	linked := func(session *http.Cookie, want string) {
		t.Helper()
		if body := expect(200, "GET", "/api/v1/auth/providers", "", session); !strings.Contains(body, `"linked":`+want) {
			t.Fatal(body)
		}
	}
	email := func(address string) *http.Cookie {
		t.Helper()
		expect(202, "POST", "/api/v1/auth/email/request", `{"email":"`+address+`"}`, nil)
		w := do("POST", "/api/v1/auth/email/verify", `{"token":"`+strings.TrimPrefix(link, origin+"/login#")+`"}`)
		return cookie(w, "__Host-session")
	}

	if body := expect(200, "GET", "/api/v1/auth/providers", "", nil); body != "{\"providers\":[\"google\",\"telegram\"],\"linked\":[]}\n" {
		t.Fatal(body)
	}
	expect(404, "POST", "/api/v1/auth/other/start", "{}", nil)
	run("google", "unknown", "failed", nil)
	run("google", "unproven", "email", nil)
	run("google", "", "cancelled", nil)

	started := do("POST", "/api/v1/auth/google/start", "{}")
	flow := cookie(started, "__Host-login")
	for _, c := range []*http.Cookie{nil, flow} {
		w := do("GET", "/api/v1/auth/google/callback?code=owner&state=forged", "", c)
		if w.Header().Get("Location") != origin+"/admin/sign-in?error=expired" || cookie(w, "__Host-session") != nil {
			t.Fatal("forged state")
		}
	}
	state := strings.Split(flow.Value, ".")[2]
	if w := do("GET", "/api/v1/auth/telegram/callback?code=solo&state="+state, "", flow); !strings.HasSuffix(w.Header().Get("Location"), "error=expired") {
		t.Fatal("flow of another provider")
	}

	// Google opens the account of the same confirmed email.
	owner := email("provider-owner@example.org")
	expect(201, "POST", "/api/v1/organizations", `{"name":"Provider"}`, owner)
	google := run("google", "owner", "", nil)
	if body := expect(200, "GET", "/api/v1/stores", "", google); !strings.Contains(body, `"Provider"`) {
		t.Fatal(body)
	}
	run("google", "other", "taken", nil)
	linked(owner, `["google"]`)

	// A trial account without stores gives its Telegram back.
	trial := run("telegram", "trial", "", nil)
	run("telegram", "trial", "", owner)
	linked(owner, `["google","telegram"]`)
	expect(401, "GET", "/api/v1/stores", "", trial)
	if body := expect(200, "GET", "/api/v1/stores", "", run("telegram", "trial", "", nil)); !strings.Contains(body, `"Provider"`) {
		t.Fatal(body)
	}

	// A Telegram user works without an email.
	solo := run("telegram", "solo", "", nil)
	created := expect(201, "POST", "/api/v1/organizations", `{"name":"Solo"}`, solo)
	expect(403, "GET", "/api/v1/staff", "", solo)
	var opened struct {
		StoreID string `json:"store_id"`
	}
	if err := json.Unmarshal([]byte(created), &opened); err != nil || opened.StoreID == "" {
		t.Fatal("no solo store", err)
	}
	if _, err := admin.Exec(t.Context(), "UPDATE tezroq.store_setups SET launched_at=now() WHERE store_id=$1", opened.StoreID); err != nil {
		t.Fatal(err)
	}

	if body := expect(200, "GET", "/api/v1/staff", "", solo); !strings.Contains(body, `"email":""`) || !strings.Contains(body, `"name":"Aziza"`) {
		t.Fatal(body)
	}
	expect(204, "POST", "/api/v1/auth/refresh", "{}", solo)
	solo = run("telegram", "solo", "", nil)
	run("telegram", "solo", "taken", email("provider-second@example.org"))
	if body := expect(200, "GET", "/api/v1/stores", "", solo); !strings.Contains(body, `"Solo"`) {
		t.Fatal(body)
	}

	// Google adds the email to a Telegram user. Then every session has the same key.
	first := run("telegram", "late", "", nil)
	second := run("telegram", "late", "", nil)
	run("google", "late", "", first)
	third := email("provider-late@example.org")
	linked(third, `["google","telegram"]`)
	expect(204, "POST", "/api/v1/auth/logout-all", "{}", third)
	for _, session := range []*http.Cookie{first, second, third} {
		expect(401, "GET", "/api/v1/stores", "", session)
	}
	run("google", "late", "expired", first)

	var users int
	err = admin.QueryRow(t.Context(), `SELECT count(*) FROM tezroq.users WHERE email LIKE 'provider-%' OR name IN ('Aziza','Trial','Late')`).Scan(&users)
	if err != nil || users != 4 {
		t.Fatalf("users %d %v", users, err)
	}
}
