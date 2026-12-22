package login

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// Identity is an account that a provider verified.
type Identity struct {
	Subject string
	// Email is empty if the provider is not authoritative for the address.
	Email string
	Name  string
}

// Provider is an external login with the authorization code flow and PKCE.
type Provider interface {
	URL(state, nonce, verifier string) string
	Identity(ctx context.Context, code, nonce, verifier string) (Identity, error)
}

var (
	errTaken   = errors.New("taken")
	errEmail   = errors.New("email")
	errExpired = errors.New("expired")
)

const flowCookie = "__Host-login"

func (s *Service) providers(w http.ResponseWriter, r *http.Request) {
	out := struct {
		Providers []string `json:"providers"`
		Linked    []string `json:"linked"`
	}{slices.Sorted(maps.Keys(s.Providers)), []string{}}
	if out.Providers == nil {
		out.Providers = []string{}
	}
	if cookie, err := r.Cookie("__Host-session"); err == nil && cookie.Value != "" {
		err := s.DB.QueryRow(r.Context(), `SELECT coalesce(array_agg(i.provider ORDER BY i.provider),'{}')
 FROM tezroq.sessions s JOIN tezroq.identities i ON i.user_id=CASE s.provider
  WHEN 'email' THEN (SELECT id FROM tezroq.users WHERE email=s.external_id)
  WHEN 'user' THEN s.external_id::uuid END
 WHERE s.digest=$1 AND s.expires_at>now()`, digest(cookie.Value)).Scan(&out.Linked)
		if err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(out)
}

// start keeps the secrets of the flow in a cookie, so any API instance can finish it.
func (s *Service) start(w http.ResponseWriter, r *http.Request) {
	if status := s.admit(r, true); status != 0 {
		w.WriteHeader(status)
		return
	}
	name := chi.URLParam(r, "provider")
	provider := s.Providers[name]
	if provider == nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	var input struct{ Link bool }
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1024))
	if err != nil || json.Unmarshal(data, &input) != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	mode := "login"
	if input.Link {
		mode = "link"
	}
	state, nonce, verifier := rand.Text(), rand.Text(), rand.Text()+rand.Text()
	http.SetCookie(w, &http.Cookie{Name: flowCookie, Value: strings.Join([]string{name, mode, state, nonce, verifier}, "."),
		Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: 600})
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]string{"url": provider.URL(state, nonce, verifier)})
}

func (s *Service) callback(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "provider")
	provider := s.Providers[name]
	if provider == nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	http.SetCookie(w, &http.Cookie{Name: flowCookie, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: -1})
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	finish := func(failure string) {
		target := s.Origin + s.adminPath() + "sign-in"
		if failure != "" {
			target += "?error=" + failure
		}
		http.Redirect(w, r, target, http.StatusSeeOther)
	}
	if !s.allow(s.clientIP(r), 20) {
		finish("limit")
		return
	}
	var flow []string
	if cookie, err := r.Cookie(flowCookie); err == nil {
		flow = strings.Split(cookie.Value, ".")
	}
	query := r.URL.Query()
	if len(flow) != 5 || flow[0] != name || subtle.ConstantTimeCompare([]byte(flow[2]), []byte(query.Get("state"))) != 1 {
		finish("expired")
		return
	}
	if query.Get("error") != "" || query.Get("code") == "" {
		finish("cancelled")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	identity, err := provider.Identity(ctx, query.Get("code"), flow[3], flow[4])
	if err != nil {
		log.Printf("%s login: %v", name, err)
		finish("failed")
		return
	}
	link := flow[1] == "link"
	session := ""
	if cookie, err := r.Cookie("__Host-session"); link && err == nil {
		session = cookie.Value
	}
	secret := rand.Text()
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if link {
			return connect(ctx, tx, name, identity, session)
		}
		return open(ctx, tx, name, identity, secret)
	})
	switch {
	case errors.Is(err, errTaken), errors.Is(err, errEmail), errors.Is(err, errExpired):
		finish(err.Error())
	case err != nil:
		log.Printf("%s login: storage failed", name)
		finish("failed")
	default:
		if !link {
			setSession(w, secret, sellerIdle)
		}
		finish("")
	}
}

func identityOwner(ctx context.Context, tx pgx.Tx, provider string, id Identity) (string, error) {
	var user string
	err := tx.QueryRow(ctx, "SELECT user_id::text FROM tezroq.identities WHERE provider=$1 AND external_id=$2", provider, id.Subject).Scan(&user)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return user, err
}

func addIdentity(ctx context.Context, tx pgx.Tx, provider string, id Identity, user string) error {
	tag, err := tx.Exec(ctx, `INSERT INTO tezroq.identities(provider,external_id,user_id)
 VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, provider, id.Subject, user)
	if err == nil && tag.RowsAffected() == 0 {
		return errTaken
	}
	return err
}

// open starts a seller session. An unknown identity joins the user with the same confirmed email or a new user.
func open(ctx context.Context, tx pgx.Tx, provider string, id Identity, secret string) error {
	user, err := identityOwner(ctx, tx, provider, id)
	if err != nil {
		return err
	}
	if user == "" {
		switch {
		case id.Email != "":
			user, err = EnsureUser(ctx, tx, Seller{Email: id.Email})
		case provider == "telegram":
			err = tx.QueryRow(ctx, "INSERT INTO tezroq.users(name) VALUES (left($1,200)) RETURNING id::text", id.Name).Scan(&user)
		default:
			return errEmail
		}
		if err != nil {
			return err
		}
		if err := addIdentity(ctx, tx, provider, id, user); err != nil {
			return err
		}
	}
	// All sessions of one user share one key, so logout-all ends each of them.
	_, err = tx.Exec(ctx, `INSERT INTO tezroq.sessions(digest,provider,external_id,expires_at)
 SELECT $1,CASE WHEN email IS NULL THEN 'user' ELSE 'email' END,coalesce(email,id::text),now()+make_interval(secs=>$3)
 FROM tezroq.users WHERE id=$2`, digest(secret), user, sellerIdle)
	return err
}

// connect adds the identity to the user of the active session.
func connect(ctx context.Context, tx pgx.Tx, provider string, id Identity, session string) error {
	seller, err := LockSeller(ctx, tx, session, true)
	if errors.Is(err, pgx.ErrNoRows) {
		return errExpired
	}
	if err != nil {
		return err
	}
	user, err := EnsureUser(ctx, tx, seller)
	if err != nil {
		return err
	}
	owner, err := identityOwner(ctx, tx, provider, id)
	switch {
	case err != nil:
		return err
	case owner == "":
		err = addIdentity(ctx, tx, provider, id, user)
	case owner != user:
		err = takeIdentity(ctx, tx, provider, id, owner, user)
	}
	if err != nil || id.Email == "" || seller.Email != "" {
		return err
	}
	tag, err := tx.Exec(ctx, `UPDATE tezroq.users SET email=$2 WHERE id=$1 AND email IS NULL
 AND NOT EXISTS (SELECT FROM tezroq.users WHERE email=$2)`, user, id.Email)
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	_, err = tx.Exec(ctx, "UPDATE tezroq.sessions SET provider='email',external_id=$2 WHERE provider='user' AND external_id=$1", user, id.Email)
	return err
}

// takeIdentity moves the identity from a user without an email and stores.
// Such a user appears when a seller tries Telegram before linking it.
func takeIdentity(ctx context.Context, tx pgx.Tx, provider string, id Identity, owner, user string) error {
	if err := tenant.User(ctx, tx, owner); err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `UPDATE tezroq.identities i SET user_id=$4 FROM tezroq.users u
 WHERE i.provider=$1 AND i.external_id=$2 AND i.user_id=$3 AND u.id=i.user_id AND u.email IS NULL
 AND NOT EXISTS (SELECT FROM tezroq.memberships m WHERE m.user_id=$3)
 AND NOT EXISTS (SELECT FROM tezroq.identities x WHERE x.user_id=$4 AND x.provider=$1)`, provider, id.Subject, owner, user)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errTaken
	}
	_, err = tx.Exec(ctx, "UPDATE tezroq.sessions SET expires_at=now() WHERE provider='user' AND external_id=$1 AND expires_at>now()", owner)
	return err
}
