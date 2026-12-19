package database

import (
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func checkLogin(t *testing.T, p *pgxpool.Pool) {
	var link string
	s := login.Service{DB: p, Address: integrations.Address, Send: func(_, v string) error { link = v; return nil }, Buyer: func(string, time.Time) (string, []byte) { return "42", []byte("fixture") }}
	r := chi.NewRouter()
	s.Register(r)
	post := func(path, body string, want int) {
		req := httptest.NewRequest("POST", "/api/v1/auth/"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s got %d want %d", path, w.Code, want)
		}
		if want == 204 {
			cookies := w.Result().Cookies()
			if len(cookies) != 1 || !cookies[0].HttpOnly || !cookies[0].Secure {
				t.Fatal("cookie")
			}
		}
	}
	request := func() string {
		post("email/request", `{"email":"a@example.org"}`, 202)
		return `{"token":"` + strings.TrimPrefix(link, "/login#") + `"}`
	}
	body := request()
	post("email/verify", body, 204)
	post("email/verify", body, 401)
	body = request()
	if _, err := p.Exec(t.Context(), "UPDATE tezroq.login_links SET expires_at=now()"); err != nil {
		t.Fatal(err)
	}
	post("email/verify", body, 401)
	post("telegram", "{}", 204)
	post("telegram", "{}", 401)
}
