package main

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/chat"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/setup"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/modules/quote"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/onboarding"
	"github.com/khafiy-labs/tezroq-app/internal/platform/operator"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan/request"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/startup"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/khafiy-labs/tezroq-app/database"
)

func health(ping func(context.Context) error, observers ...func(http.Handler) http.Handler) chi.Router {
	r := chi.NewRouter()
	// Do not persist caller-supplied values as audit correlation IDs.
	r.Use(func(next http.Handler) http.Handler {
		identified := middleware.RequestID(next)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			r.Header.Del("X-Request-ID")
			identified.ServeHTTP(w, r)
		})
	})
	for _, observe := range observers {
		r.Use(observe)
	}
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("X-Request-ID", middleware.GetReqID(r.Context()))
			w.Header().Set("Cache-Control", "no-store")
			next.ServeHTTP(w, r)
		})
	})
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer func() {
				if v := recover(); v != nil {
					if v == http.ErrAbortHandler {
						panic(v)
					}
					log.Print("handler panic")
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(500)
					json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": "INTERNAL_ERROR", "message_key": "internal.error", "request_id": middleware.GetReqID(r.Context()), "fields": []string{}}})
				}
			}()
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

	cfg, err := startup.Load()
	if err != nil {
		log.Fatal(err)
	}
	pool, err := database.Open(ctx, cfg.Database, database.API, cfg.Replicas, 5*time.Second)
	if err != nil {
		log.Fatal("invalid database configuration")
	}
	defer pool.Close()
	var tasks sync.WaitGroup
	defer tasks.Wait()
	defer stop()
	shutdown := telemetry(ctx)
	defer shutdown()
	handler := monitored(pool)
	api, err := loadAPI(ctx, cfg)
	if err != nil {
		log.Fatal(err)
	}
	origin := api.origin
	svc := login.Service{DB: pool, Origin: origin, Admin: api.admin, Proxies: api.proxies, Providers: api.providers, Address: integrations.Address, Buyer: func(raw string, now time.Time) (login.Account, []byte) {
		return integrations.Telegram(cfg.Token, raw, now)
	}}
	stores := store.Handler{DB: pool, Origin: origin, Platform: api.platform}
	if cfg.Send != nil {
		svc.Send = func(to, link string) error {
			return cfg.Send(to, integrations.LoginSubject, integrations.LoginText(link))
		}
		stores.Invite = func(to, token string) error {
			return cfg.Send(to, integrations.InviteSubject, integrations.InviteText(origin+api.admin+"invite#"+token))
		}
	}
	if bucket := api.bucket; bucket != nil {
		stores.Media = bucket
		startup.Go(&tasks, stop, func() {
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
		})
	}
	bots := &bot.Service{DB: pool, Key: cfg.BotKey, Origin: origin, AppPath: api.storefront, Shared: sharedBot(cfg.Token), Media: stores.Media, Chat: api.chat}
	if api.managed {
		bots.ManagedToken = cfg.Token
	}
	svc.BotBuyer = func(ctx context.Context, id, raw string, now time.Time) (login.Account, []byte, error) {
		return bots.Buyer(ctx, bot.ParseID(id), raw, now)
	}
	chats := &chat.Service{On: api.chat, Bots: bots, Keep: api.keep}
	if api.bucket != nil {
		chats.Files = api.bucket
	}
	// Without its webhook the shared bot cannot receive /start.
	if api.bot != "" && api.bot == strconv.FormatInt(bots.Shared, 10) {
		chats.Token = cfg.Token
		stores.Bot = bots.Shared
	} else if api.chat {
		log.Print("buyer chats disabled in the shared bot")
	}
	stores.Chat = chats.Enabled()
	for _, loop := range chats.Loops() {
		startup.Go(&tasks, stop, func() { loop(ctx) })
	}
	routes(handler, &svc, stores, bots, chats, api)
	server := newServer(ctx, onboarding.PublicHosts(handler, pool, api.domain, origin, bots.Enabled()))

	startup.Go(&tasks, stop, func() {
		<-ctx.Done()
		timeout, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(timeout); err != nil {
			log.Print(err)
		}

	})
	if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}

}

// routes mounts every API route. contract_test.go compares them with
// contracts/openapi.
func routes(r chi.Router, svc *login.Service, stores store.Handler, bots *bot.Service, chats *chat.Service, api apiConfig) {
	svc.Register(r)
	r.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(stores.DB, api.bot, api.secret, bots, chats))
	r.Post("/api/v1/organizations", organization.Create(stores.DB, stores.Origin))
	stores.Register(r)
	request.Register(r, stores)
	bot.Register(r, stores, bots)
	catalog.Register(r, stores)
	cart.Register(r, stores, chats.OrderStatus)
	chat.Register(r, stores, chats)
	quote.Register(r, stores)
	policy.Register(r, stores, chats.Enabled(), api.domain != "")
	setup.Register(r, stores, api.domain != "")
	central, _ := url.Parse(api.origin)
	hostname := ""
	if central != nil {
		hostname = central.Hostname()
	}
	onboarding.Register(r, stores, api.domain, hostname, bots.Enabled())
	inventory.Register(r, stores)
	payment.Register(r, stores, api.sandbox, api.payments...)
	operator.Register(r, stores, api.admin, bots)
}

// sharedBot reads the bot ID, which is the first part of every token.
func sharedBot(token string) int64 {
	id, _, _ := strings.Cut(token, ":")
	n, _ := strconv.ParseInt(id, 10, 64)
	return n
}

func newServer(ctx context.Context, h http.Handler) *http.Server {
	return &http.Server{Addr: ":8080", Handler: h, ReadTimeout: 35 * time.Second, ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 40 * time.Second, BaseContext: func(net.Listener) context.Context { return ctx }}
}

var adminPath = regexp.MustCompile(`^/([a-z0-9-]+/)*$`)

type apiConfig struct {
	origin, admin, platform, storefront, bot, secret, domain string
	proxies                                                  []netip.Prefix
	providers                                                map[string]login.Provider
	bucket                                                   *integrations.Bucket
	sandbox                                                  payment.Sandbox
	// payments are the sandbox connections of payment providers.
	payments []payment.Connection
	// chat turns on the buyer chats of the bots.
	chat    bool
	managed bool
	// keep is how many days the chat messages are kept.
	keep int
}

func loadAPI(ctx context.Context, c startup.Config) (apiConfig, error) {
	a := apiConfig{origin: os.Getenv("LOGIN_ORIGIN"), bot: os.Getenv("TELEGRAM_BOT_ID"), secret: os.Getenv("TELEGRAM_WEBHOOK_SECRET")}
	u, e := url.Parse(a.origin)
	if a.origin != "" && (e != nil || u.Host == "" || a.origin != "https://"+u.Host && (c.Env != "local" || u.Hostname() != "localhost" || a.origin != "http://"+u.Host)) || a.origin == "" && c.Send != nil {
		return a, errors.New("invalid LOGIN_ORIGIN")
	}
	if a.domain, e = onboarding.Domain(os.Getenv("STORE_BASE_DOMAIN"), a.origin); e != nil {
		return a, e
	}
	if a.admin = os.Getenv("ADMIN_PATH"); a.admin == "" {
		a.admin = "/"
	}
	if !adminPath.MatchString(a.admin) {
		return a, errors.New("invalid ADMIN_PATH")
	}
	if a.platform = os.Getenv("PLATFORM_PATH"); a.platform == "" {
		a.platform = "/platform/"
	}
	if !adminPath.MatchString(a.platform) || a.platform == a.admin {
		return a, errors.New("invalid PLATFORM_PATH")
	}
	if a.storefront = os.Getenv("STOREFRONT_PATH"); a.storefront == "" {
		// Keep an explicitly configured legacy admin installation compatible.
		a.storefront = "/app/"
		if a.admin != "/" {
			a.storefront = "/"
		}
	}
	if !adminPath.MatchString(a.storefront) || a.storefront == a.admin || a.storefront == a.platform ||
		(a.storefront != "/" && (strings.HasPrefix(a.storefront, "/api/") || strings.HasPrefix(a.storefront, "/login/") || strings.HasPrefix(a.storefront, "/health/") || strings.HasPrefix(a.storefront, a.platform))) {
		return a, errors.New("invalid STOREFRONT_PATH")
	}
	for _, raw := range strings.Fields(os.Getenv("TRUSTED_PROXIES")) {
		prefix, err := netip.ParsePrefix(raw)
		if err != nil {
			return a, errors.New("invalid TRUSTED_PROXIES")
		}
		a.proxies = append(a.proxies, prefix)
	}
	a.providers = map[string]login.Provider{}
	for name, connect := range map[string]func(id, secret, redirect string) *integrations.OIDC{
		"google": integrations.Google, "telegram": integrations.TelegramLogin,
	} {
		prefix := strings.ToUpper(name)
		id, secret := os.Getenv(prefix+"_CLIENT_ID"), os.Getenv(prefix+"_CLIENT_SECRET")
		if (id == "") != (secret == "") || id != "" && a.origin == "" {
			return a, errors.New("incomplete " + name + " login configuration")
		}
		if id != "" {
			a.providers[name] = connect(id, secret, a.origin+"/api/v1/auth/"+name+"/callback")
		}
	}
	botID, parseErr := strconv.ParseInt(a.bot, 10, 64)
	if (a.bot == "") != (a.secret == "") || a.bot != "" && (parseErr != nil || botID <= 0) {
		return a, errors.New("incomplete Telegram webhook configuration")
	}
	if a.bot == "" {
		log.Print("Telegram webhook disabled")
	}
	switch os.Getenv("BUYER_CHAT") {
	case "":
	case "on":
		a.chat = true
	default:
		return a, errors.New("invalid BUYER_CHAT")
	}
	switch os.Getenv("MANAGED_BOTS") {
	case "":
	case "on":
		if a.bot == "" || botID != sharedBot(c.Token) || len(c.BotKey) != bot.KeySize || !strings.HasPrefix(a.origin, "https://") {
			return a, errors.New("incomplete MANAGED_BOTS configuration")
		}
		a.managed = true
	default:
		return a, errors.New("invalid MANAGED_BOTS")
	}
	if raw := os.Getenv("CHAT_RETENTION_DAYS"); raw != "" {
		if a.keep, e = strconv.Atoi(raw); e != nil || a.keep < 30 || a.keep > 3650 {
			return a, errors.New("invalid CHAT_RETENTION_DAYS")
		}
	}
	if raw := os.Getenv("PAYMENT_SANDBOX"); raw != "" {
		if c.Env == "production" || c.Env == "" || json.Unmarshal([]byte(raw), &a.sandbox) != nil || len(a.sandbox.Secret) < 32 || a.sandbox.Store == "" {
			return a, errors.New("invalid or prohibited PAYMENT_SANDBOX")
		}
	} else {
		log.Print("sandbox webhook disabled")
	}
	if raw := os.Getenv("CLICK_SANDBOX"); raw != "" {
		click, err := payment.ParseClickSandboxes(raw)
		if c.Env == "production" || c.Env == "" || err != nil {
			return a, errors.New("invalid or prohibited CLICK_SANDBOX")
		}
		a.payments = append(a.payments, click...)
	}
	endpoint, name, key, secret := os.Getenv("MEDIA_ENDPOINT"), os.Getenv("MEDIA_BUCKET"), os.Getenv("MEDIA_ACCESS_KEY"), os.Getenv("MEDIA_SECRET_KEY")
	if endpoint == "" && name == "" && key == "" && secret == "" {
		log.Print("media disabled")
		return a, nil
	}
	a.bucket, e = integrations.PrivateBucket(ctx, endpoint, name, key, secret)
	return a, e
}
