package main

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/startup"
)

func TestRecovery(t *testing.T) {
	r := health(func(context.Context) error { panic("sensitive") })
	for _, tc := range []struct {
		path   string
		status int
	}{{"ready", 500}, {"live", 200}} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/health/"+tc.path, nil))
		if w.Code != tc.status || strings.Contains(w.Body.String(), "sensitive") || w.Header().Get("X-Request-ID") == "" {
			t.Fatal(w.Code)
		}
	}
}

func TestShutdownStream(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	})
	srv := httptest.NewUnstartedServer(h)
	srv.Config = newServer(ctx, h)
	if srv.Config.WriteTimeout <= 0 {
		t.Fatal("no write timeout")
	}
	srv.Start()
	defer srv.Close()
	res, err := srv.Client().Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	deadline, stop := context.WithTimeout(t.Context(), time.Second)
	defer stop()
	cancel()
	if err := srv.Config.Shutdown(deadline); err != nil {
		t.Fatal(err)
	}
	if _, err := res.Body.Read(make([]byte, 1)); err != io.EOF {
		t.Fatal(err)
	}
}

func TestProductionConfig(t *testing.T) {
	for _, key := range strings.Fields("LOGIN_ORIGIN ADMIN_PATH PLATFORM_PATH STOREFRONT_PATH TRUSTED_PROXIES GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET TELEGRAM_CLIENT_ID TELEGRAM_CLIENT_SECRET TELEGRAM_BOT_ID TELEGRAM_WEBHOOK_SECRET PAYMENT_SANDBOX CLICK_SANDBOX MEDIA_ENDPOINT MEDIA_BUCKET MEDIA_ACCESS_KEY MEDIA_SECRET_KEY") {
		t.Setenv(key, "")
	}
	cfg := startup.Config{Env: "production"}
	a, err := loadAPI(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	r := health(nil)
	payment.Register(r, store.Handler{}, a.sandbox, a.payments...)
	for _, path := range []string{"sandbox/shop", "click/12"} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/webhooks/payments/"+path, nil))
		if w.Code != 404 {
			t.Fatal(path, w.Code)
		}
	}
	click := `{"organization_id":"o","store_id":"s","actor_id":"a","merchant_id":"12","service_id":"34","secret_key":"sandbox-key-not-real","pay_url":"https://pay.example.test/pay"}`
	t.Setenv("CLICK_SANDBOX", click)
	for _, env := range []string{"production", ""} {
		if _, err := loadAPI(t.Context(), startup.Config{Env: env}); err == nil || strings.Contains(err.Error(), "sandbox-key") {
			t.Fatal("CLICK sandbox in environment", env, err)
		}
	}
	if a, err := loadAPI(t.Context(), startup.Config{Env: "local"}); err != nil || len(a.payments) != 1 {
		t.Fatal("local CLICK sandbox", err)
	}
	// Array configuration also remains prohibited in production.
	branchA := strings.Replace(click, `"service_id":"34"`, `"service_id":"34","branch_id":"d0000000-0000-4000-8000-0000000e3001"`, 1)
	branchB := strings.Replace(branchA, `"service_id":"34"`, `"service_id":"35"`, 1)
	branchB = strings.Replace(branchB, "0000000e3001", "0000000e3002", 1)
	t.Setenv("CLICK_SANDBOX", "["+branchA+","+branchB+"]")
	if a, err := loadAPI(t.Context(), startup.Config{Env: "local"}); err != nil || len(a.payments) != 2 {
		t.Fatal("local branch sandbox", err)
	}
	if _, err := loadAPI(t.Context(), cfg); err == nil {
		t.Fatal("production branch sandbox allowed")
	}
	t.Setenv("CLICK_SANDBOX", strings.Replace(click, "pay.example.test", "my.click.uz", 1))
	if _, err := loadAPI(t.Context(), startup.Config{Env: "local"}); err == nil {
		t.Fatal("the sandbox accepts the live payment page")
	}
	t.Setenv("CLICK_SANDBOX", "")
	for _, key := range []string{"PAYMENT_SANDBOX", "CLICK_SANDBOX", "MEDIA_ENDPOINT", "LOGIN_ORIGIN", "ADMIN_PATH", "PLATFORM_PATH", "STOREFRONT_PATH", "TRUSTED_PROXIES", "GOOGLE_CLIENT_ID", "TELEGRAM_CLIENT_SECRET"} {
		t.Setenv(key, "invalid")
		if _, err := loadAPI(t.Context(), cfg); err == nil {
			t.Fatal(key)
		}
		t.Setenv(key, "")
	}
	t.Setenv("LOGIN_ORIGIN", "http://localhost:5173")
	if _, err := loadAPI(t.Context(), cfg); err == nil {
		t.Fatal("production accepts an HTTP origin")
	}
	if a, err := loadAPI(t.Context(), startup.Config{Env: "local"}); err != nil || a.admin != "/" || a.storefront != "/app/" || len(a.providers) != 0 {
		t.Fatal("local origin", err)
	}
	t.Setenv("GOOGLE_CLIENT_ID", "id")
	t.Setenv("GOOGLE_CLIENT_SECRET", "secret")
	a, err = loadAPI(t.Context(), startup.Config{Env: "local"})
	if err != nil || len(a.providers) != 1 || !strings.Contains(a.providers["google"].URL("s", "n", "v"), url.QueryEscape("http://localhost:5173/api/v1/auth/google/callback")) {
		t.Fatal("google login", err)
	}
}

// C13: neither perfectly signed test-provider request can reach a payment
// handler in a production router. The monitored request records the refusal
// without echoing the signature, body, test key or order/attempt identifier.
func TestProductionRejectsSignedTestCallbacks(t *testing.T) {
	for _, key := range strings.Fields("LOGIN_ORIGIN ADMIN_PATH PLATFORM_PATH STOREFRONT_PATH TRUSTED_PROXIES GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET TELEGRAM_CLIENT_ID TELEGRAM_CLIENT_SECRET TELEGRAM_BOT_ID TELEGRAM_WEBHOOK_SECRET BUYER_CHAT CHAT_RETENTION_DAYS PAYMENT_SANDBOX CLICK_SANDBOX MEDIA_ENDPOINT MEDIA_BUCKET MEDIA_ACCESS_KEY MEDIA_SECRET_KEY") {
		t.Setenv(key, "")
	}
	const (
		org     = "10000000-0000-4000-8000-00000000c130"
		shop    = "20000000-0000-4000-8000-00000000c130"
		actor   = "30000000-0000-4000-8000-00000000c130"
		order   = "40000000-0000-4000-8000-00000000c130"
		attempt = "50000000-0000-4000-8000-00000000c130"
		secret  = "c13-dummy-sandbox-key-not-real-0001"
	)
	cfg := startup.Config{Env: "production"}
	a, err := loadAPI(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	var logs bytes.Buffer
	old := slog.Default()
	defer slog.SetDefault(old)
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logs, nil)))
	r := monitored(nil) // A wrongly mounted handler cannot have a DB connection.
	routes(r, &login.Service{}, store.Handler{}, &bot.Service{}, &chat.Service{Bots: &bot.Service{}}, a)
	fake := payment.Fake{Recorder: payment.Recorder{Organization: org, Store: shop, Actor: actor}, Secret: []byte(secret)}
	amount := payment.Amount{Order: order, Currency: "UZS", Minor: 45000000}
	e := payment.Event{Amount: amount, Merchant: shop, Transaction: "c13-fixture", Status: "succeeded"}
	fakeSign := hex.EncodeToString(fake.Sign(e))
	fakeBody := `{"order_id":"` + order + `","amount_minor":"45000000","currency":"UZS","transaction":"c13-fixture","status":"succeeded"}`
	at := "2026-12-24 10:00:00"
	sum := md5.Sum([]byte("1001" + "34" + secret + attempt + "450000.00" + "0" + at))
	clickSign := hex.EncodeToString(sum[:])
	clickBody := url.Values{"click_trans_id": {"1001"}, "service_id": {"34"}, "click_paydoc_id": {"1"}, "merchant_trans_id": {attempt}, "amount": {"450000.00"}, "action": {"0"}, "error": {"0"}, "sign_time": {at}, "sign_string": {clickSign}}.Encode()
	for _, tc := range []struct{ path, body, kind, signature string }{
		{"sandbox/" + shop, fakeBody, "application/json", fakeSign},
		{"click/12", clickBody, "application/x-www-form-urlencoded", ""},
	} {
		w := httptest.NewRecorder()
		req := httptest.NewRequest("POST", "/api/v1/webhooks/payments/"+tc.path, strings.NewReader(tc.body))
		req.Header.Set("Content-Type", tc.kind)
		req.Header.Set("X-Signature", tc.signature)
		r.ServeHTTP(w, req)
		if w.Code != 404 || w.Header().Get("X-Request-ID") == "" {
			t.Fatalf("C13 signed test message reached production: %d", w.Code)
		}
		if !strings.Contains(logs.String(), w.Header().Get("X-Request-ID")) {
			t.Fatal("C13 refusal not recorded")
		}
	}
	if strings.Count(logs.String(), `"status":404`) != 2 {
		t.Fatal("C13 two refused messages were not recorded")
	}
	for _, sensitive := range []string{secret, order, attempt, fakeSign, clickSign} {
		if strings.Contains(logs.String(), sensitive) {
			t.Fatal("C13 sensitive callback data logged")
		}
	}
	cfgFixture, err := json.Marshal(payment.Sandbox{Fake: fake, Expected: amount})
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("PAYMENT_SANDBOX", string(cfgFixture))
	if _, err := loadAPI(t.Context(), startup.Config{Env: "local"}); err != nil {
		t.Fatal("the synthetic configuration must be valid in isolation", err)
	}
	if _, err := loadAPI(t.Context(), cfg); err == nil || err.Error() != "invalid or prohibited PAYMENT_SANDBOX" {
		t.Fatal("production accepted test configuration", err)
	}
	t.Setenv("PAYMENT_SANDBOX", "")
	t.Setenv("CLICK_SANDBOX", `{"organization_id":"`+org+`","store_id":"`+shop+`","actor_id":"`+actor+`","merchant_id":"12","service_id":"34","secret_key":"`+secret+`","pay_url":"https://pay.example.test/pay"}`)
	if _, err := loadAPI(t.Context(), startup.Config{Env: "local"}); err != nil {
		t.Fatal("CLICK test configuration must be valid in isolation", err)
	}
	if _, err := loadAPI(t.Context(), cfg); err == nil || err.Error() != "invalid or prohibited CLICK_SANDBOX" {
		t.Fatal("production accepted CLICK test configuration", err)
	}
}

func TestAppPaths(t *testing.T) {
	t.Setenv("ADMIN_PATH", "")
	t.Setenv("PLATFORM_PATH", "")
	t.Setenv("STOREFRONT_PATH", "")
	a, err := loadAPI(t.Context(), startup.Config{Env: "local"})
	if err != nil || a.admin != "/" || a.storefront != "/app/" || a.platform != "/platform/" {
		t.Fatal(a.admin, a.storefront, a.platform, err)
	}
	t.Setenv("ADMIN_PATH", "/admin/")
	a, err = loadAPI(t.Context(), startup.Config{Env: "local"})
	if err != nil || a.storefront != "/" {
		t.Fatal("legacy deployment", a.storefront, err)
	}
	for _, value := range []string{"/admin/", "/platform/", "/api/v1/", "/login/", "/health/", "https://example.org/"} {
		t.Setenv("STOREFRONT_PATH", value)
		if _, err := loadAPI(t.Context(), startup.Config{Env: "local"}); err == nil {
			t.Errorf("invalid path accepted: %s", value)
		}
	}
}

func TestManagedBotsOptIn(t *testing.T) {
	for _, key := range strings.Fields("LOGIN_ORIGIN ADMIN_PATH PLATFORM_PATH STOREFRONT_PATH TRUSTED_PROXIES GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET TELEGRAM_CLIENT_ID TELEGRAM_CLIENT_SECRET TELEGRAM_BOT_ID TELEGRAM_WEBHOOK_SECRET BUYER_CHAT CHAT_RETENTION_DAYS MANAGED_BOTS PAYMENT_SANDBOX CLICK_SANDBOX MEDIA_ENDPOINT MEDIA_BUCKET MEDIA_ACCESS_KEY MEDIA_SECRET_KEY") {
		t.Setenv(key, "")
	}
	cfg := startup.Config{Env: "test"}
	off, err := loadAPI(t.Context(), cfg)
	if err != nil || off.managed {
		t.Fatal("managed creation must be off by default", err)
	}
	t.Setenv("MANAGED_BOTS", "on")
	if _, err := loadAPI(t.Context(), cfg); err == nil || err.Error() != "incomplete MANAGED_BOTS configuration" {
		t.Fatal("incomplete managed configuration accepted", err)
	}
	t.Setenv("LOGIN_ORIGIN", "https://app.example.org")
	t.Setenv("TELEGRAM_BOT_ID", "9400")
	t.Setenv("TELEGRAM_WEBHOOK_SECRET", "fixture-secret")
	cfg.Token = "9401:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	cfg.BotKey = make([]byte, 32)
	if _, err := loadAPI(t.Context(), cfg); err == nil {
		t.Fatal("manager token of another bot accepted")
	}
	cfg.Token = "9400:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	a, err := loadAPI(t.Context(), cfg)
	if err != nil || !a.managed {
		t.Fatal("explicit mock configuration unavailable", err)
	}
}
