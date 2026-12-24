package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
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
