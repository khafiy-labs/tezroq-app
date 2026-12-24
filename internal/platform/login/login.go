package login

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"io"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"time"
)

type DB interface {
	dbsql.DBTX
	Begin(context.Context) (pgx.Tx, error)
}
type Service struct {
	DB      DB
	Send    func(string, string) error
	Address func(string) bool
	Buyer   func(string, time.Time) (Account, []byte)
	// BotBuyer is Buyer for the bot of a store.
	BotBuyer func(context.Context, string, string, time.Time) (Account, []byte, error)
	Origin   string
	// Admin is the path of the admin panel on Origin.
	Admin string
	// Proxies lists reverse proxies besides loopback.
	Proxies []netip.Prefix
	// Providers holds the configured external logins by name.
	Providers map[string]Provider
	mu        sync.Mutex
	minute    int64
	counts    map[string]int
	keys      []string
	next      int
}

// A trusted reverse proxy appends the peer address to X-Forwarded-For.
func (s *Service) clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip, err := netip.ParseAddr(host)
	if err != nil {
		return host
	}
	ip = ip.Unmap()
	trusted := ip.IsLoopback() || slices.ContainsFunc(s.Proxies, func(p netip.Prefix) bool { return p.Contains(ip) })
	if headers := r.Header.Values("X-Forwarded-For"); trusted && len(headers) > 0 {
		value := headers[len(headers)-1]
		if peer, err := netip.ParseAddr(strings.TrimSpace(value[strings.LastIndexByte(value, ',')+1:])); err == nil {
			return peer.Unmap().String()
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

// Seller sessions end after 12 idle hours. Buyer sessions end after one hour.
const sellerIdle = 12 * 60 * 60

func digest(v string) []byte { h := sha256.Sum256([]byte(v)); return h[:] }

func (s *Service) Register(r chi.Router) {
	r.Get("/login", s.page())
	r.Get("/api/v1/auth/providers", s.providers)
	r.Post("/api/v1/auth/{provider}/start", s.start)
	r.Get("/api/v1/auth/{provider}/callback", s.callback)
	for _, path := range []string{"email/request", "email/verify", "telegram", "refresh", "logout", "logout-all"} {
		r.Post("/api/v1/auth/"+path, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(s.handle(w, r, path))
		})
	}
}

func (s *Service) adminPath() string {
	if s.Admin == "" {
		return "/"
	}
	return s.Admin
}

// admit returns zero or the status that refuses the request.
func (s *Service) admit(r *http.Request, needOrigin bool) int {
	if !s.allow(s.clientIP(r), 20) {
		return 429
	}
	if origin := r.Header.Get("Origin"); (needOrigin && origin == "") || (origin != "" && origin != s.Origin) {
		return 403
	}
	if strings.TrimSpace(strings.SplitN(r.Header.Get("Content-Type"), ";", 2)[0]) != "application/json" {
		return 400
	}
	return 0
}

func setSession(w http.ResponseWriter, secret string, maxAge int) {
	http.SetCookie(w, &http.Cookie{Name: "__Host-session", Value: secret, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: maxAge})
}

func (s *Service) handle(w http.ResponseWriter, r *http.Request, path string) int {
	if status := s.admit(r, path == "refresh" || path == "logout" || path == "logout-all"); status != 0 {
		return status
	}
	var input struct{ Email, Token, InitData, Bot string }
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16384))
	if err != nil || json.Unmarshal(data, &input) != nil {
		return 400
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	secret := rand.Text()
	q := dbsql.New(s.DB)
	var changed int64
	maxAge := 3600
	if path == "email/verify" {
		maxAge = sellerIdle
	}
	switch path {
	case "refresh", "logout", "logout-all":
		cookie, e := r.Cookie("__Host-session")
		if e != nil || cookie.Value == "" {
			return 401
		}
		current := digest(cookie.Value)
		switch path {
		case "refresh":
			var left int32
			left, err = q.RefreshSession(ctx, dbsql.RefreshSessionParams{NewDigest: digest(secret), IdleSeconds: sellerIdle, Digest: current})
			if errors.Is(err, pgx.ErrNoRows) {
				return 401
			}
			maxAge = int(left)
		case "logout":
			changed, err = q.EndSession(ctx, current)
		case "logout-all":
			changed, err = q.EndAllSessions(ctx, current)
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
		err = q.CreateLoginLink(ctx, dbsql.CreateLoginLinkParams{Digest: digest(secret), Email: input.Email})
		if err != nil || s.Send(input.Email, s.Origin+"/login#"+secret) != nil {
			return 503
		}
		return 202
	case "email/verify":
		changed, err = q.OpenEmailSession(ctx, dbsql.OpenEmailSessionParams{Digest: digest(secret), IdleSeconds: sellerIdle, LinkDigest: digest(input.Token)})
	case "telegram":
		// Never try a second token. The owner of a store bot can sign data for
		// any Telegram user, so the session must keep the bot that signed it.
		var account Account
		var proof []byte
		switch {
		case input.Bot != "" && s.BotBuyer != nil:
			if account, proof, err = s.BotBuyer(ctx, input.Bot, input.InitData, time.Now()); err != nil {
				return 503
			}
		case input.Bot == "" && s.Buyer != nil:
			account, proof = s.Buyer(input.InitData, time.Now())
		}
		if account.ID == "" || len(proof) != sha256.Size {
			return 401
		}
		if !s.allow("telegram:"+input.Bot+":"+account.ID, 10) {
			return 429
		}
		changed, err = q.OpenBuyerSession(ctx, dbsql.OpenBuyerSessionParams{Digest: digest(secret), ExternalID: account.ID, Proof: proof,
			Bot: input.Bot, Name: account.Name, Username: account.Username})
	}
	if err != nil {
		return 503
	}
	if path != "refresh" && changed == 0 {
		return 401
	}
	setSession(w, secret, maxAge)
	return 204
}

// Seller is an active seller session and the store it has selected, if any.
// UserID is set only for a user without an email.
type Seller struct {
	Email          string
	UserID         string
	OrganizationID string
	StoreID        string
}

// ActiveSeller locks the active seller session until the operation completes.
// It returns pgx.ErrNoRows when the cookie has no active seller session.
func ActiveSeller(ctx context.Context, tx pgx.Tx, cookie string) (Seller, error) {
	return LockSeller(ctx, tx, cookie, false)
}

// LockSeller takes an exclusive lock before writes that may consume session quota.
func LockSeller(ctx context.Context, tx pgx.Tx, cookie string, write bool) (Seller, error) {
	q := dbsql.New(tx)
	if write {
		s, err := q.LockSellerSession(ctx, digest(cookie))
		return Seller(s), err
	}
	s, err := q.ShareSellerSession(ctx, digest(cookie))
	return Seller(s), err
}

// SelectStore records the active store on the seller session. The caller
// must have verified the membership in the same transaction.
func SelectStore(ctx context.Context, tx pgx.Tx, cookie, organizationID, storeID string) error {
	changed, err := dbsql.New(tx).SelectSessionStore(ctx, dbsql.SelectSessionStoreParams{OrganizationID: organizationID, StoreID: storeID, Digest: digest(cookie)})
	if err == nil && changed != 1 {
		err = pgx.ErrNoRows
	}
	return err
}

// FindUser returns an empty ID for a verified email without a user yet.
func FindUser(ctx context.Context, tx pgx.Tx, s Seller) (string, error) {
	if s.UserID != "" {
		return s.UserID, nil
	}
	id, err := dbsql.New(tx).FindUserByEmail(ctx, s.Email)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return id, err
}

// EnsureUser creates the user of a verified email on first use.
func EnsureUser(ctx context.Context, tx pgx.Tx, s Seller) (string, error) {
	if s.UserID == "" {
		if err := dbsql.New(tx).EnsureEmailUser(ctx, s.Email); err != nil {
			return "", err
		}
	}
	return FindUser(ctx, tx, s)
}

// ReserveMedia counts successful reservations across refreshes and store switches.
func ReserveMedia(ctx context.Context, tx pgx.Tx, cookie string) (bool, error) {
	reserved, err := dbsql.New(tx).ReserveSessionUpload(ctx, digest(cookie))
	return reserved == 1, err
}

func ReserveOrganization(ctx context.Context, tx pgx.Tx, cookie string) (bool, error) {
	reserved, err := dbsql.New(tx).ReserveSessionOrganization(ctx, digest(cookie))
	return reserved == 1, err
}
