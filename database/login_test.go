package database

import (
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func checkLogin(t *testing.T, p *pgxpool.Pool) {
	var link string
	const origin = "https://example.org"
	var session *http.Cookie
	source := origin
	s := login.Service{DB: p, Origin: origin, Address: integrations.Address, Send: func(_, v string) error { link = v; return nil }, Buyer: func(string, time.Time) (string, []byte) { return "42", []byte("fixture") }}
	r := chi.NewRouter()
	s.Register(r)
	post := func(path, body string, want int) {
		req := httptest.NewRequest("POST", "/api/v1/auth/"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", source)
		if path == "telegram" {
			req.RemoteAddr = "192.0.2.2:1234"
		}
		if session != nil {
			req.AddCookie(session)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s got %d want %d", path, w.Code, want)
		}
		if want == 204 {
			cookies := w.Result().Cookies()
			if len(cookies) != 1 || !cookies[0].HttpOnly || !cookies[0].Secure || cookies[0].SameSite != http.SameSiteLaxMode || cookies[0].Path != "/" || cookies[0].Name != "__Host-session" {
				t.Fatal("cookie")
			}
			session = cookies[0]
			if strings.HasPrefix(path, "logout") {
				if session.MaxAge >= 0 || session.Value != "" {
					t.Fatal("cookie not cleared")
				}
			} else if session.MaxAge != 3600 || session.Value == "" {
				t.Fatal("session lifetime")
			}
		}
	}
	request := func() string {
		post("email/request", `{"email":"a@example.org"}`, 202)
		return `{"token":"` + strings.TrimPrefix(link, origin+"/login#") + `"}`
	}
	body := request()
	post("email/verify", body, 204)
	post("email/verify", body, 401)
	first := session
	body = request()
	if _, err := p.Exec(t.Context(), "UPDATE tezroq.login_links SET expires_at=now()"); err != nil {
		t.Fatal(err)
	}
	post("email/verify", body, 401)
	post("telegram", "{}", 204)
	buyer := session
	post("telegram", "{}", 401)
	session = first
	source = ""
	post("refresh", "{}", 403)
	source = "https://other.example.org"
	post("logout-all", "{}", 403)
	source = origin
	post("refresh", "{}", 204)
	rotated := session
	session = first
	post("refresh", "{}", 401)
	post("email/verify", request(), 204)
	second := session
	session = rotated
	post("logout", "{}", 204)
	session = rotated
	post("refresh", "{}", 401)
	post("email/verify", request(), 204)
	third := session
	session = second
	post("logout-all", "{}", 204)
	session = third
	post("refresh", "{}", 401)
	session = second
	post("refresh", "{}", 401)
	session = buyer
	post("refresh", "{}", 204)
}
