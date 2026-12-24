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
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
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
		out.Linked, err = dbsql.New(s.DB).ListLinkedProviders(r.Context(), digest(cookie.Value))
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
	user, err := dbsql.New(tx).GetIdentityUser(ctx, dbsql.GetIdentityUserParams{Provider: provider, ExternalID: id.Subject})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return user, err
}

func addIdentity(ctx context.Context, tx pgx.Tx, provider string, id Identity, user string) error {
	added, err := dbsql.New(tx).AddIdentity(ctx, dbsql.AddIdentityParams{Provider: provider, ExternalID: id.Subject, UserID: user})
	if err == nil && added == 0 {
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
			user, err = dbsql.New(tx).CreateNamedUser(ctx, id.Name)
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
	return dbsql.New(tx).OpenUserSession(ctx, dbsql.OpenUserSessionParams{Digest: digest(secret), IdleSeconds: sellerIdle, UserID: user})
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
	q := dbsql.New(tx)
	changed, err := q.SetUserEmail(ctx, dbsql.SetUserEmailParams{Email: id.Email, ID: user})
	if err != nil || changed == 0 {
		return err
	}
	return q.MoveUserSessions(ctx, dbsql.MoveUserSessionsParams{Email: id.Email, UserID: user})
}

// takeIdentity moves the identity from a user without an email and stores.
// Such a user appears when a seller tries Telegram before linking it.
func takeIdentity(ctx context.Context, tx pgx.Tx, provider string, id Identity, owner, user string) error {
	if err := tenant.User(ctx, tx, owner); err != nil {
		return err
	}
	q := dbsql.New(tx)
	moved, err := q.TakeIdentity(ctx, dbsql.TakeIdentityParams{UserID: user, Provider: provider, ExternalID: id.Subject, OwnerID: owner})
	if err != nil {
		return err
	}
	if moved == 0 {
		return errTaken
	}
	return q.EndUserSessions(ctx, owner)
}
