package integrations

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
)

func TestOIDC(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	b64 := base64.RawURLEncoding.EncodeToString
	sign := func(claims map[string]any) string {
		body, _ := json.Marshal(claims)
		data := b64([]byte(`{"alg":"RS256","kid":"k"}`)) + "." + b64(body)
		sum := sha256.Sum256([]byte(data))
		sig, _ := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, sum[:])
		return data + "." + b64(sig)
	}
	const verifier = "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz"
	var claims map[string]any
	forge := false
	mux := http.NewServeMux()
	srv := httptest.NewServer(mux)
	defer srv.Close()
	mux.HandleFunc("/keys", func(w http.ResponseWriter, _ *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"keys": []any{map[string]string{
			"kty": "RSA", "alg": "RS256", "use": "sig", "kid": "k", "n": b64(key.N.Bytes()), "e": b64(big.NewInt(int64(key.E)).Bytes()),
		}}})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		id, secret, _ := r.BasicAuth()
		if id != "client" || secret != "secret" || r.FormValue("code") != "code" || r.FormValue("code_verifier") != verifier || r.FormValue("redirect_uri") != "https://example.org/callback" {
			w.WriteHeader(400)
			w.Write([]byte(`{"error":"invalid_grant","error_description":"private"}`))
			return
		}
		token := sign(claims)
		if forge {
			token = token[:len(token)-8] + "AAAAAAAA"
		}
		json.NewEncoder(w).Encode(map[string]string{"access_token": "a", "token_type": "Bearer", "id_token": token})
	})
	open := func(google bool) *OIDC {
		o := newOIDC(oidc.ProviderConfig{IssuerURL: srv.URL, AuthURL: srv.URL + "/auth", TokenURL: srv.URL + "/token", JWKSURL: srv.URL + "/keys", Algorithms: []string{oidc.RS256}},
			"client", "secret", "https://example.org/callback", oidc.ScopeOpenID)
		o.google = google
		return o
	}
	for name, tc := range map[string]struct {
		change       map[string]any
		google, fail bool
		email, title string
	}{
		"gmail":            {google: true, email: "seller@gmail.com", title: "Seller"},
		"workspace":        {change: map[string]any{"email": "a@shop.uz", "hd": "shop.uz"}, google: true, email: "a@shop.uz", title: "Seller"},
		"foreign mailbox":  {change: map[string]any{"email": "a@mail.example"}, google: true, title: "Seller"},
		"unverified":       {change: map[string]any{"email_verified": false}, google: true, title: "Seller"},
		"google nonce":     {change: map[string]any{"nonce": nil}, google: true, fail: true},
		"telegram":         {change: map[string]any{"nonce": nil, "name": nil}, title: "seller"},
		"telegram nonce":   {change: map[string]any{"nonce": "other"}, fail: true},
		"another client":   {change: map[string]any{"aud": "other"}, fail: true},
		"another issuer":   {change: map[string]any{"iss": "https://example.org"}, fail: true},
		"expired":          {change: map[string]any{"exp": time.Now().Add(-time.Hour).Unix()}, fail: true},
		"missing subject":  {change: map[string]any{"sub": nil}, fail: true},
		"forged signature": {google: true, fail: true},
	} {
		claims = map[string]any{"iss": srv.URL, "aud": "client", "sub": "42", "exp": time.Now().Add(time.Minute).Unix(), "iat": time.Now().Unix(),
			"nonce": "nonce", "email": "Seller@gmail.com", "email_verified": true, "name": "Seller", "preferred_username": "seller"}
		for k, v := range tc.change {
			claims[k] = v
			if v == nil {
				delete(claims, k)
			}
		}
		forge = name == "forged signature"
		id, err := open(tc.google).Identity(t.Context(), "code", "nonce", verifier)
		if (err != nil) != tc.fail || !tc.fail && (id.Subject != "42" || id.Email != tc.email || id.Name != tc.title) {
			t.Errorf("%s: %+v %v", name, id, err)
		}
	}
	if _, err := open(true).Identity(t.Context(), "used", "nonce", verifier); err == nil || err.Error() != `token request refused: "invalid_grant"` {
		t.Fatal(err)
	}
	target, err := url.Parse(open(true).URL("state", "nonce", verifier))
	q := target.Query()
	sum := sha256.Sum256([]byte(verifier))
	if err != nil || q.Get("state") != "state" || q.Get("nonce") != "nonce" || q.Get("code_challenge") != b64(sum[:]) || q.Get("code_challenge_method") != "S256" || q.Get("client_secret") != "" {
		t.Fatal(target)
	}
}
