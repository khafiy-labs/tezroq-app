package database

import (
	"crypto/hmac"
	"crypto/sha256"
	"fmt"
	"net/url"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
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
	sends := 0
	peer := ""
	const origin = "https://example.org"
	var session *http.Cookie
	source := origin
	lifetime := 12 * 60 * 60
	s := login.Service{DB: p, Origin: origin, Address: integrations.Address, Send: func(_, v string) error { sends++; link = v; return nil }, Buyer: func(raw string, _ time.Time) (login.Account, []byte) {
		return integrations.Telegram("fixture", raw, time.Unix(1300, 0))
	}}
	r := chi.NewRouter()
	s.Register(r)
	post := func(path, body string, want int) {
		req := httptest.NewRequest("POST", "/api/v1/auth/"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", source)
		if path == "telegram" {
			req.RemoteAddr = "192.0.2.2:1234"
		}
		if peer != "" {
			req.RemoteAddr = "127.0.0.1:1234"
			req.Header.Set("X-Forwarded-For", "192.0.2.1, "+peer)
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
			} else if session.MaxAge != lifetime || session.Value == "" {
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
	signed := func(bot string, date int) string {
		key := hmac.New(sha256.New, []byte("WebAppData"))
		key.Write([]byte(bot))
		mac := hmac.New(sha256.New, key.Sum(nil))
		const user = `{"id":42}`
		fmt.Fprintf(mac, "auth_date=%d\nuser=%s", date, user)
		return fmt.Sprintf(`{"initData":"user=%s&auth_date=%d&hash=%x","provider":"email","email":"a@example.org"}`, url.QueryEscape(user), date, mac.Sum(nil))
	}
	verify := s.Buyer
	s.Buyer = nil
	post("telegram", "{}", 401)
	s.Buyer = func(string, time.Time) (login.Account, []byte) { return login.Account{ID: "42"}, nil }
	post("telegram", "{}", 401)
	s.Buyer = verify
	valid := signed("fixture", 1299)
	post("telegram", signed("other", 1299), 401)
	post("telegram", signed("fixture", 1000), 401)
	post("telegram", strings.Replace(valid, "42", "43", 1), 401)
	lifetime = 3600
	post("telegram", valid, 204)
	lifetime = 12 * 60 * 60
	buyer := session
	post("telegram", strings.Replace(valid, "user=", "%75ser=", 1), 401)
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
	lifetime = 3600
	post("refresh", "{}", 204)
	lifetime = 12 * 60 * 60

	digest := sha256.Sum256([]byte(session.Value))
	var buyerOnly bool
	err := p.QueryRow(t.Context(), `SELECT provider='telegram' AND external_id='42'
 FROM tezroq.sessions WHERE digest=$1`, digest[:]).Scan(&buyerOnly)
	if err != nil || !buyerOnly {
		t.Fatal("expected refreshed Telegram buyer")
	}
	post("logout", "{}", 204)
	post("telegram", valid, 401)

	for i := 1; i <= 21; i++ {
		peer = fmt.Sprintf("198.51.100.%d", i)
		post("email/request", fmt.Sprintf(`{"email":"client%d@example.org"}`, i), 202)
	}
	before := sends
	for i := 0; i < 5; i++ {
		peer = fmt.Sprintf("203.0.113.%d", i+1)
		post("email/request", `{"email":"Case@Example.org"}`, 202)
	}
	post("email/request", `{"email":"case@example.org"}`, 429)
	if sends-before != 5 {
		t.Fatal("mail quota")
	}
	post("email/verify", `{"token":"`+strings.TrimPrefix(link, origin+"/login#")+`"}`, 204)
	h := sha256.Sum256([]byte(session.Value))
	tag, err := p.Exec(t.Context(), `UPDATE tezroq.sessions SET created_at=now()-interval '30 days' WHERE digest=$1 AND external_id='case@example.org'`, h[:])
	if err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("normalized session %v", err)
	}
	post("refresh", "{}", 401)
}

func checkLoginCleanup(t *testing.T, p *pgxpool.Pool, url string) {
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cleanup fixture connection")
	}
	defer admin.Close(ctx)
	_, err = admin.Exec(ctx, `
 INSERT INTO tezroq.sessions(digest,provider,external_id,telegram_proof,created_at,expires_at) VALUES
 ('oldproof','telegram','101','p1',now()-interval '6 minutes',now()+interval '1 hour'),
 ('recent','telegram','102','p2',now(),now()-interval '1 second'),
 ('expired','email','expired@example.org',NULL,now(),now()-interval '1 second');
 INSERT INTO tezroq.telegram_updates VALUES (777,1,now()-interval '25 hours'),(777,2,now());
 INSERT INTO tezroq.login_links VALUES ('stale','stale@example.org',now()-interval '1 second')`)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = p.Exec(ctx, "SELECT tezroq.cleanup_login()"); err != nil {
		t.Fatal(err)
	}
	var ok bool
	err = admin.QueryRow(ctx, `SELECT
 EXISTS(SELECT FROM tezroq.sessions WHERE digest='oldproof' AND telegram_proof IS NULL)
 AND EXISTS(SELECT FROM tezroq.sessions WHERE digest='recent' AND telegram_proof='p2')
 AND NOT EXISTS(SELECT FROM tezroq.sessions WHERE digest='expired')
 AND NOT EXISTS(SELECT FROM tezroq.login_links WHERE digest='stale')
 AND (SELECT array_agg(update_id) FROM tezroq.telegram_updates WHERE bot_id=777)=ARRAY[2::bigint]`).Scan(&ok)
	if err != nil || !ok {
		t.Fatalf("cleanup retention %v", err)
	}
}
