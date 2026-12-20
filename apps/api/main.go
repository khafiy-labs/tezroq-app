package main

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/modules/quote"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/khafiy-labs/tezroq-app/database"
)

func health(ping func(context.Context) error) chi.Router {
	r := chi.NewRouter()
	// Do not persist caller-supplied values as audit correlation IDs.
	r.Use(func(next http.Handler) http.Handler {
		identified := middleware.RequestID(next)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Header.Del("X-Request-ID")
			identified.ServeHTTP(w, r)
		})
	})
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("X-Request-ID", middleware.GetReqID(r.Context()))
			w.Header().Set("Cache-Control", "no-store")
			next.ServeHTTP(w, r)
		})
	})
	r.Get("/health/live", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	r.Get("/health/ready", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if ping(ctx) != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	return r
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	pool, err := database.Open(ctx, os.Getenv("DATABASE_URL"), database.API, os.Getenv("DB_REPLICAS"), 5*time.Second)
	if err != nil {
		log.Fatal("invalid database configuration")
	}
	defer pool.Close()
	handler := health(pool.Ping)
	origin := os.Getenv("LOGIN_ORIGIN")
	u, e := url.Parse(origin)
	if origin != "" && (e != nil || u.Host == "" || origin != "https://"+u.Host) {
		log.Fatal("invalid LOGIN_ORIGIN")
	}
	svc := login.Service{DB: pool, Origin: origin, Address: integrations.Address, Buyer: func(raw string, now time.Time) (string, []byte) {
		return integrations.Telegram(os.Getenv("TELEGRAM_BOT_TOKEN"), raw, now)
	}}
	if origin != "" {
		switch os.Getenv("LOGIN_MAIL") {
		case "local":
			if dir := os.Getenv("LOGIN_DIR"); dir != "" && os.Getenv("APP_ENV") == "local" {
				svc.Send = integrations.Local(dir)
			}
		case "smtp":
			svc.Send = integrations.SMTP(os.Getenv("SMTP_HOST"), os.Getenv("SMTP_USER"), os.Getenv("SMTP_PASSWORD"), os.Getenv("SMTP_FROM"))
		}
	}
	svc.Register(handler)
	handler.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(pool, os.Getenv("TELEGRAM_BOT_ID"), os.Getenv("TELEGRAM_WEBHOOK_SECRET")))
	handler.Post("/api/v1/organizations", organization.Create(pool, origin))
	stores := store.Handler{DB: pool, Origin: origin}
	if bucket := integrations.PrivateBucket(ctx); bucket != nil {
		stores.Media = bucket
		go func() {
			tick := time.NewTicker(5 * time.Second)
			defer tick.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-tick.C:
					c, cancel := context.WithTimeout(ctx, 15*time.Second)
					if stores.Cleanup(c) != nil {
						log.Print("media cleanup failed")
					}
					cancel()
				}
			}
		}()
	}
	stores.Register(handler)
	catalog.Register(handler, stores)
	cart.Register(handler, stores)
	quote.Register(handler, stores)
	var sandbox payment.Sandbox
	if raw := os.Getenv("PAYMENT_SANDBOX"); raw != "" && json.Unmarshal([]byte(raw), &sandbox) != nil {
		log.Fatal("invalid PAYMENT_SANDBOX")
	}
	inventory.Register(handler, stores)
	payment.Register(handler, stores, sandbox)
	server := &http.Server{Addr: ":8080", Handler: handler, ReadTimeout: 35 * time.Second, ReadHeaderTimeout: 5 * time.Second}
	done := make(chan struct{})
	go func() {
		<-ctx.Done()
		timeout, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(timeout); err != nil {
			log.Print(err)
		}
		close(done)
	}()
	if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
	<-done
}
