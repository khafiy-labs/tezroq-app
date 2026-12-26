package onboarding

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// PublicHosts leaves the configured central host alone. Wildcard subdomains
// handle only a public Telegram landing redirect, never login or buyer APIs.
// No forwarded header is trusted and no caller cookie is inspected.
func PublicHosts(next http.Handler, pool *pgxpool.Pool, base, origin string, botEnabled bool) http.Handler {
	if base == "" {
		return next
	}
	u, _ := url.Parse(origin)
	central := strings.ToLower(u.Host)
	return publicHosts(next, base, central, func(ctx context.Context, slug string) (string, error) {
		if !botEnabled {
			return "", pgx.ErrNoRows
		}
		var target string
		err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			shop, err := store.OpenShop(ctx, tx, slug)
			if err != nil {
				return err
			}
			if shop.Suspended || (shop.State != store.Live && shop.State != store.InquiriesOnly) {
				return pgx.ErrNoRows
			}
			q := dbsql.New(tx)
			d, err := q.GetStoreOnboarding(ctx, dbsql.GetStoreOnboardingParams{OrganizationID: shop.OrganizationID, StoreID: shop.StoreID})
			if err != nil {
				return err
			}
			if d.AddressAt == nil {
				return pgx.ErrNoRows
			}
			b, err := q.OnboardingBot(ctx, dbsql.OnboardingBotParams{OrganizationID: shop.OrganizationID, StoreID: shop.StoreID})
			if err != nil {
				return err
			}
			if !b.Ready || !botName.MatchString(b.Username) {
				return pgx.ErrNoRows
			}
			target = b.Username
			return nil
		})
		return target, err
	})
}

// CertificatePath answers the proxy before it asks for the certificate of a
// host (on_demand_tls in Caddy). Without it anybody could use up the limits of
// the certificate authority with random names.
const CertificatePath = "/tls-check"

func publicHosts(next http.Handler, base, central string, lookup func(context.Context, string) (string, error)) http.Handler {
	slots := make(chan struct{}, 32)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := strings.ToLower(r.Host)
		if host == central {
			next.ServeHTTP(w, r)
			return
		}
		hostname, port, err := net.SplitHostPort(host)
		if err == nil && port != "" && strings.HasSuffix(hostname, "."+base) {
			http.NotFound(w, r)
			return
		}
		if !strings.HasSuffix(host, "."+base) {
			if r.URL.Path == "/health/live" || r.URL.Path == "/health/ready" {
				next.ServeHTTP(w, r)
				return
			}
			if r.URL.Path == CertificatePath && r.Method == http.MethodGet {
				certificate(w, r, base, central, lookup)
				return
			}
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		slug := strings.TrimSuffix(host, "."+base)
		if !validLabel(slug) || reserved[slug] || r.URL.Path != "/" || r.URL.RawPath != "" || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
			http.NotFound(w, r)
			return
		}
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			http.Error(w, "Temporarily unavailable", 503)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		username, err := lookup(ctx, slug)
		if errors.Is(err, pgx.ErrNoRows) || err == nil && !botName.MatchString(username) {
			http.NotFound(w, r)
			return
		}
		if err != nil {
			http.Error(w, "Temporarily unavailable", 503)
			return
		}
		// Not a startapp link: a menu alone doesn't establish Main Mini App.
		http.Redirect(w, r, "https://t.me/"+username, http.StatusFound)
	})
}

// certificate allows only the address of an open store with a working bot.
func certificate(w http.ResponseWriter, r *http.Request, base, central string, lookup func(context.Context, string) (string, error)) {
	domain := strings.ToLower(r.URL.Query().Get("domain"))
	slug, ok := strings.CutSuffix(domain, "."+base)
	if !ok || domain == central || !validLabel(slug) || reserved[slug] {
		http.NotFound(w, r)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	switch _, err := lookup(ctx, slug); {
	case errors.Is(err, pgx.ErrNoRows):
		http.NotFound(w, r)
	case err != nil:
		http.Error(w, "Temporarily unavailable", 503)
	default:
		w.WriteHeader(http.StatusOK)
	}
}
