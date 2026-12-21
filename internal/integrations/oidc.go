package integrations

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// OIDC logs in with the authorization code flow and PKCE.
type OIDC struct {
	config   oauth2.Config
	verifier *oidc.IDTokenVerifier
	client   *http.Client
	google   bool
}

// Google uses fixed endpoints, so the API starts without a request to Google.
func Google(id, secret, redirect string) *OIDC {
	o := newOIDC(oidc.ProviderConfig{
		IssuerURL:  "https://accounts.google.com",
		AuthURL:    "https://accounts.google.com/o/oauth2/v2/auth",
		TokenURL:   "https://oauth2.googleapis.com/token",
		JWKSURL:    "https://www.googleapis.com/oauth2/v3/certs",
		Algorithms: []string{oidc.RS256},
	}, id, secret, redirect, oidc.ScopeOpenID, "email", "profile")
	o.google = true
	return o
}

func TelegramLogin(id, secret, redirect string) *OIDC {
	return newOIDC(oidc.ProviderConfig{
		IssuerURL:  "https://oauth.telegram.org",
		AuthURL:    "https://oauth.telegram.org/auth",
		TokenURL:   "https://oauth.telegram.org/token",
		JWKSURL:    "https://oauth.telegram.org/.well-known/jwks.json",
		Algorithms: []string{oidc.RS256, oidc.ES256},
	}, id, secret, redirect, oidc.ScopeOpenID, "profile")
}

func newOIDC(p oidc.ProviderConfig, id, secret, redirect string, scopes ...string) *OIDC {
	client := &http.Client{Timeout: 8 * time.Second}
	provider := p.NewProvider(oidc.ClientContext(context.Background(), client))
	endpoint := provider.Endpoint()
	endpoint.AuthStyle = oauth2.AuthStyleInHeader
	return &OIDC{
		config:   oauth2.Config{ClientID: id, ClientSecret: secret, RedirectURL: redirect, Endpoint: endpoint, Scopes: scopes},
		verifier: provider.Verifier(&oidc.Config{ClientID: id}),
		client:   client,
	}
}

func (o *OIDC) URL(state, nonce, verifier string) string {
	options := []oauth2.AuthCodeOption{oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier)}
	if o.google {
		options = append(options, oauth2.SetAuthURLParam("prompt", "select_account"))
	}
	return o.config.AuthCodeURL(state, options...)
}

func (o *OIDC) Identity(ctx context.Context, code, nonce, verifier string) (login.Identity, error) {
	var out login.Identity
	ctx = oidc.ClientContext(ctx, o.client)
	token, err := o.config.Exchange(ctx, code, oauth2.VerifierOption(verifier))
	if err != nil {
		// The full error contains the reply of the provider.
		var reply *oauth2.RetrieveError
		if errors.As(err, &reply) {
			return out, fmt.Errorf("token request refused: %q", reply.ErrorCode)
		}
		return out, errors.New("token request failed")
	}
	raw, _ := token.Extra("id_token").(string)
	id, err := o.verifier.Verify(ctx, raw)
	if err != nil {
		return out, err
	}
	// Telegram documents the nonce only for its JavaScript login. PKCE and the state protect both flows.
	if id.Nonce != nonce && (o.google || id.Nonce != "") {
		return out, errors.New("nonce mismatch")
	}
	var claims struct {
		Email    string `json:"email"`
		Verified bool   `json:"email_verified"`
		Domain   string `json:"hd"`
		Name     string `json:"name"`
		Username string `json:"preferred_username"`
	}
	if err := id.Claims(&claims); err != nil {
		return out, errors.New("invalid claims")
	}
	if id.Subject == "" {
		return out, errors.New("no subject")
	}
	out = login.Identity{Subject: id.Subject, Name: claims.Name}
	if out.Name == "" {
		out.Name = claims.Username
	}
	// Google is authoritative only for Gmail and Workspace. Another address can have a new owner.
	email := strings.ToLower(claims.Email)
	if o.google && claims.Verified && (claims.Domain != "" || strings.HasSuffix(email, "@gmail.com")) && Address(email) {
		out.Email = email
	}
	return out, nil
}
