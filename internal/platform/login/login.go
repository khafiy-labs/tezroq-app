package login

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

type DB interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}
type Service struct {
	DB      DB
	Send    func(string, string) error
	Address func(string) bool
	Buyer   func(string, time.Time) (string, []byte)
	Origin  string
	mu      sync.Mutex
	minute  int64
	counts  map[string]int
	keys    []string
	next    int
}

// The loopback reverse proxy appends the peer address to X-Forwarded-For.
func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	if headers := r.Header.Values("X-Forwarded-For"); ip.IsLoopback() && len(headers) > 0 {
		value := headers[len(headers)-1]
		if peer := net.ParseIP(strings.TrimSpace(value[strings.LastIndexByte(value, ',')+1:])); peer != nil {
			return peer.String()
		}
	}
	return ip.String()
}

func (s *Service) allow(host string, limit int) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if m := time.Now().Unix() / 60; s.counts == nil || s.minute != m {
		s.minute = m
		s.keys = nil
		s.next = 0
		s.counts = make(map[string]int)
	}
	if s.counts[host] >= limit {
		return false
	}
	if s.counts[host] == 0 {
		if len(s.keys) == 10000 {
			delete(s.counts, s.keys[s.next])
			s.keys[s.next] = host
			s.next = (s.next + 1) % len(s.keys)
		} else {
			s.keys = append(s.keys, host)
		}
	}
	s.counts[host]++
	return true
}

func digest(v string) []byte { h := sha256.Sum256([]byte(v)); return h[:] }

func (s *Service) Register(r chi.Router) {
	r.Get("/login", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Write([]byte(`<!doctype html><title>Tezroq</title><button>Kirish</button><script>
const token=location.hash.slice(1);
history.replaceState(null,"","/login");
document.querySelector("button").onclick=async()=>{
const res=await fetch("/api/v1/auth/email/verify",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token})});
document.body.textContent=res.ok?"Kirish muvaffaqiyatli":"Havola yaroqsiz";
}</script>`))
	})
	for _, path := range []string{"email/request", "email/verify", "telegram", "refresh", "logout", "logout-all"} {
		r.Post("/api/v1/auth/"+path, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(s.handle(w, r, path))
		})
	}
}

func (s *Service) handle(w http.ResponseWriter, r *http.Request, path string) int {
	if !s.allow(clientIP(r), 20) {
		return 429
	}
	sessionAction := path == "refresh" || path == "logout" || path == "logout-all"
	if origin := r.Header.Get("Origin"); (sessionAction && origin == "") || (origin != "" && origin != s.Origin) {
		return 403
	}
	if strings.TrimSpace(strings.SplitN(r.Header.Get("Content-Type"), ";", 2)[0]) != "application/json" {
		return 400
	}
	var input struct{ Email, Token, InitData string }
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16384))
	if err != nil || json.Unmarshal(data, &input) != nil {
		return 400
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	secret := rand.Text()
	var tag pgconn.CommandTag
	maxAge := 3600
	switch path {
	case "refresh", "logout", "logout-all":
		cookie, e := r.Cookie("__Host-session")
		if e != nil || cookie.Value == "" {
			return 401
		}
		current := digest(cookie.Value)
		switch path {
		case "refresh":
			tag, err = s.DB.Exec(ctx, `UPDATE tezroq.sessions SET digest=$2, expires_at=least(now()+interval '1 hour',created_at+interval '30 days')
 WHERE digest=$1 AND expires_at>now() AND created_at>now()-interval '30 days'`, current, digest(secret))
		case "logout":
			tag, err = s.DB.Exec(ctx, `UPDATE tezroq.sessions SET expires_at=now()
 WHERE digest=$1 AND expires_at>now()`, current)
		case "logout-all":
			// Preserve proof uniqueness after revocation. Lock the authorizing session before revoking siblings.
			tag, err = s.DB.Exec(ctx, `WITH active AS (
 SELECT provider,external_id FROM tezroq.sessions WHERE digest=$1 AND expires_at>now() FOR UPDATE
 ) UPDATE tezroq.sessions s SET expires_at=now() FROM active a
 WHERE s.provider=a.provider AND s.external_id=a.external_id AND s.expires_at>now()`, current)
		}
		if path != "refresh" {
			secret = ""
			maxAge = -1
		}
	case "email/request":
		input.Email = strings.ToLower(input.Email)
		if !s.Address(input.Email) {
			return 422
		}
		if !s.allow("email:"+input.Email, 5) {
			return 429
		}
		if s.Send == nil {
			return 503
		}
		_, err = s.DB.Exec(ctx, "INSERT INTO tezroq.login_links(digest,email) VALUES ($1,$2)", digest(secret), input.Email)
		if err != nil || s.Send(input.Email, s.Origin+"/login#"+secret) != nil {
			return 503
		}
		return 202
	case "email/verify":
		tag, err = s.DB.Exec(ctx, `WITH used AS (
 DELETE FROM tezroq.login_links WHERE digest=$1 AND expires_at>now() RETURNING email
 ) INSERT INTO tezroq.sessions(digest,provider,external_id)
 SELECT $2,'email',lower(email) FROM used`, digest(input.Token), digest(secret))
	case "telegram":
		if s.Buyer == nil {
			return 401
		}
		id, proof := s.Buyer(input.InitData, time.Now())
		if id == "" || len(proof) != sha256.Size {
			return 401
		}
		if !s.allow("telegram:"+id, 10) {
			return 429
		}
		tag, err = s.DB.Exec(ctx, `INSERT INTO tezroq.sessions(digest,provider,external_id,telegram_proof)
 VALUES ($1,'telegram',$2,$3) ON CONFLICT(telegram_proof) DO NOTHING`, digest(secret), id, proof)
	}
	if err != nil {
		return 503
	}
	if tag.RowsAffected() == 0 {
		return 401
	}
	http.SetCookie(w, &http.Cookie{Name: "__Host-session", Value: secret, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: maxAge})
	return 204
}

// Seller is an active email session and the store it has selected, if any.
type Seller struct {
	Email          string
	OrganizationID string
	StoreID        string
}

// ActiveSeller locks the active seller session until the operation completes.
// It returns pgx.ErrNoRows when the cookie has no active email session.
func ActiveSeller(ctx context.Context, tx pgx.Tx, cookie string) (Seller, error) {
	return LockSeller(ctx, tx, cookie, false)
}

// LockSeller takes an exclusive lock before writes that may consume session quota.
func LockSeller(ctx context.Context, tx pgx.Tx, cookie string, write bool) (Seller, error) {
	lock := " FOR SHARE"
	if write {
		lock = " FOR UPDATE"
	}
	var s Seller
	err := tx.QueryRow(ctx, `SELECT external_id, coalesce(organization_id::text,''), coalesce(store_id::text,'')
 FROM tezroq.sessions WHERE digest=$1 AND provider='email' AND expires_at>now()`+lock, digest(cookie)).
		Scan(&s.Email, &s.OrganizationID, &s.StoreID)
	return s, err
}

// SelectStore records the active store on the seller session. The caller
// must have verified the membership in the same transaction.
func SelectStore(ctx context.Context, tx pgx.Tx, cookie, organizationID, storeID string) error {
	tag, err := tx.Exec(ctx, `UPDATE tezroq.sessions SET organization_id=$2, store_id=$3
 WHERE digest=$1 AND provider='email' AND expires_at>now()`, digest(cookie), organizationID, storeID)
	if err == nil && tag.RowsAffected() != 1 {
		err = pgx.ErrNoRows
	}
	return err
}

// SellerEmail locks the active seller session until the operation completes.
func SellerEmail(ctx context.Context, tx pgx.Tx, cookie string) (string, error) {
	var email string
	err := tx.QueryRow(ctx, `SELECT external_id FROM tezroq.sessions
 WHERE digest=$1 AND provider='email' AND expires_at>now() FOR UPDATE`, digest(cookie)).Scan(&email)
	return email, err
}

// ReserveMedia counts successful reservations across refreshes and store switches.
func ReserveMedia(ctx context.Context, tx pgx.Tx, cookie string) (bool, error) {
	tag, err := tx.Exec(ctx, `UPDATE tezroq.sessions SET uploads=uploads+1 WHERE digest=$1 AND uploads<100`, digest(cookie))
	return tag.RowsAffected() == 1, err
}

func ReserveOrganization(ctx context.Context, tx pgx.Tx, cookie string) (bool, error) {
	tag, err := tx.Exec(ctx, `UPDATE tezroq.sessions SET organizations=organizations+1 WHERE digest=$1 AND organizations<5`, digest(cookie))
	return tag.RowsAffected() == 1, err
}
