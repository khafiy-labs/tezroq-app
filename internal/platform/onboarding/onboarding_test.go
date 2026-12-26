package onboarding

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestSuggest(t *testing.T) {
	for name, want := range map[string]string{"Atlas Market": "atlas-market", "O‘zbek do‘koni": "ozbek-dokoni", "Ҳунарманд": "hunarmand", "Косметика": "kosmetika", "admin": "admin-shop", "A": "a-shop", "💐": "my-shop"} {
		got := Suggest(name)
		if got != want || !validLabel(got) || reserved[got] {
			t.Errorf("%q -> %q want %q", name, got, want)
		}
	}
}
func TestReservedServices(t *testing.T) {
	h := handler{base: "osonroq.uz", central: "savdo.osonroq.uz"}
	for _, name := range []string{"ai", "api", "auth", "control", "cyrus", "fayl", "kartograf", "pdf", "savdo", "selgo"} {
		if h.allowed(name) {
			t.Errorf("a store can take %s.osonroq.uz", name)
		}
	}
	if !h.allowed("atlas") {
		t.Error("atlas refused")
	}
}
func TestDomain(t *testing.T) {
	for _, raw := range []string{"https://example.org", "example.org/", "EXAMPLE.org", "127.0.0.1", "foo..org", "*.example.org"} {
		if _, err := Domain(raw, "https://admin.example.org"); err == nil {
			t.Errorf("accepted %q", raw)
		}
	}
	if got, err := Domain("example.org", "https://admin.example.org"); got != "example.org" || err != nil {
		t.Fatal(got, err)
	}
	if got, err := Domain("", ""); got != "" || err != nil {
		t.Fatal(got, err)
	}
}
func TestPublicHosts(t *testing.T) {
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })
	lookup := func(_ context.Context, s string) (string, error) {
		if s == "atlas" {
			return "atlas_shop_bot", nil
		}
		return "", pgx.ErrNoRows
	}
	h := publicHosts(next, "example.org", "admin.example.org", lookup)
	for _, tc := range []struct {
		host, path, method string
		status             int
		location           string
	}{
		{"admin.example.org", "/api/v1/stores", "GET", 204, ""},
		{"atlas.example.org", "/", "GET", 302, "https://t.me/atlas_shop_bot"},
		{"atlas.example.org", "/?startapp=other", "GET", 302, "https://t.me/atlas_shop_bot"},
		{"atlas.example.org", "/api/v1/stores", "GET", 404, ""},
		{"atlas.example.org", "/app/", "GET", 404, ""},
		{"atlas.example.org", "/", "POST", 404, ""},
		{"api.example.org", "/", "GET", 404, ""},
		{"a.atlas.example.org", "/", "GET", 404, ""},
		{"atlas.example.org:443", "/", "GET", 404, ""},
		{"atlas.example.org.attacker.org", "/", "GET", 404, ""},
		{"unknown.example.org", "/", "GET", 404, ""},
		{"proxy", "/tls-check?domain=atlas.example.org", "GET", 200, ""},
		{"proxy", "/tls-check?domain=unknown.example.org", "GET", 404, ""},
		{"proxy", "/tls-check?domain=api.example.org", "GET", 404, ""},
		{"proxy", "/tls-check?domain=admin.example.org", "GET", 404, ""},
		{"proxy", "/tls-check?domain=atlas.attacker.org", "GET", 404, ""},
		{"proxy", "/tls-check?domain=a.atlas.example.org", "GET", 404, ""},
		{"atlas.example.org", "/tls-check?domain=atlas.example.org", "GET", 404, ""},
	} {
		r := httptest.NewRequest(tc.method, "https://"+tc.host+tc.path, nil)
		r.Header.Set("X-Forwarded-Host", "admin.example.org")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.status || w.Header().Get("Location") != tc.location {
			t.Errorf("%s%s: %d %s", tc.host, tc.path, w.Code, w.Header().Get("Location"))
		}
	}
}

func TestOwnPublicURL(t *testing.T) {
	h := handler{base: "example.org", central: "admin.example.org"}
	base := State{Enabled: true, AddressSet: true, Domain: "example.org", Slug: "atlas", BotReady: true, BotUsername: "atlas_bot", MainApp: true}
	for _, tc := range []struct {
		name, sale, want string
		edit             func(*State)
	}{
		{"own address", "live", "https://atlas.example.org", func(*State) {}},
		{"no domain", "live", "https://t.me/atlas_bot?startapp=atlas", func(s *State) { s.Enabled = false }},
		{"menu only", "live", "https://t.me/atlas_bot", func(s *State) { s.AddressSet = false; s.MainApp = false }},
		{"paused", "paused", "", func(*State) {}},
		{"disconnected", "live", "", func(s *State) { s.BotReady = false }},
		{"invalid bot", "live", "", func(s *State) { s.BotUsername = "attacker.example/url" }},
	} {
		s := base
		tc.edit(&s)
		if got := h.publicURL(s, tc.sale); got != tc.want {
			t.Errorf("%s: %q want %q", tc.name, got, tc.want)
		}
	}
}
