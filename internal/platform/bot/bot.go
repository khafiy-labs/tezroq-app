// Package bot manages the Telegram bot of a store: its encrypted token, its
// public texts and their delivery to Telegram.
package bot

import (
	"context"
	"crypto/subtle"
	"errors"
	"log"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// Connecting a bot runs all three steps in one request, and the server ends a
// response after 40 seconds.
const (
	inspectTime = 11 * time.Second
	releaseTime = 5 * time.Second
	pushTime    = 20 * time.Second
	recordTime  = 4 * time.Second
)

// Service is disabled without a key or an HTTPS origin.
type Service struct {
	DB     *pgxpool.Pool
	Key    []byte
	Origin string
	// AppPath is the buyer route, separate from the seller panel.
	AppPath string
	// Shared is the ID of the shared bot. No store can take it.
	Shared int64
	// ManagedToken is configured explicitly for tokenless creation.
	ManagedToken string
	Media        store.Objects
	// Chat tells buyers that they can write to the store through its bot.
	Chat bool
	// Transport replaces the network in tests.
	Transport http.RoundTripper
}

var (
	ErrDisabled = &api.Error{Status: 503, Code: "BOTS_DISABLED"}
	ErrNotFound = &api.Error{Status: 404, Code: "BOT_NOT_FOUND"}
	// errInUse asks for a confirmation before the bot loses its old settings.
	errInUse = &api.Error{Status: 409, Code: "BOT_IN_USE"}
	errToken = &api.Error{Status: 422, Code: "BOT_TOKEN_INVALID", Field: "token"}
)

// Taken refuses a bot that another store or the platform uses.
type Taken struct{ Store string }

func (Taken) Error() string { return "BOT_TAKEN" }

func (e Taken) WriteError(w http.ResponseWriter) {
	api.JSON(w, 409, map[string]any{"error": map[string]string{"code": e.Error()}, "store": e.Store})
}

const defaultMenu = "Do‘konni ochish"

// Texts are the public texts that a seller can edit.
type Texts struct {
	NameUz        string `json:"name_uz"`
	NameRu        string `json:"name_ru"`
	ShortUz       string `json:"short_uz"`
	ShortRu       string `json:"short_ru"`
	DescriptionUz string `json:"description_uz"`
	DescriptionRu string `json:"description_ru"`
	WelcomeUz     string `json:"welcome_uz"`
	WelcomeRu     string `json:"welcome_ru"`
	Menu          string `json:"menu_text"`
	Photo         string `json:"photo_media"`
}

// Bot is the API form of a store bot. It never holds the token.
type Bot struct {
	ID         string `json:"bot_id"`
	Username   string `json:"username"`
	AppURL     string `json:"app_url"`
	HasMainApp bool   `json:"has_main_app"`
	Version    int64  `json:"version"`
	Texts
	PhotoURL  string     `json:"photo_url"`
	SyncedAt  *time.Time `json:"synced_at"`
	SyncError string     `json:"sync_error"`
	// Foreign means that another service has the webhook. SyncError is then
	// BOT_REJECTED, because older clients do not know this case.
	Foreign bool       `json:"foreign_webhook"`
	RetryAt *time.Time `json:"retry_at"`
	Pending []string   `json:"pending"`
	// DefaultFields hold a value from the store data. The others are custom.
	DefaultFields []string  `json:"default_fields"`
	Defaults      *Defaults `json:"defaults,omitempty"`

	number    int64
	org, shop string
	sealed    []byte
}

// Items that Push delivers.
const (
	itemWebhook = "webhook"
	itemMenu    = "menu"
	itemPhoto   = "photo"
)

type textItem struct {
	name, language string
	kind           integrations.BotText
	value          func(Texts) string
}

var textItems = []textItem{
	{"name_uz", "", integrations.BotName, func(t Texts) string { return t.NameUz }},
	{"name_ru", "ru", integrations.BotName, func(t Texts) string { return t.NameRu }},
	{"short_uz", "", integrations.BotShort, func(t Texts) string { return t.ShortUz }},
	{"short_ru", "ru", integrations.BotShort, func(t Texts) string { return t.ShortRu }},
	{"description_uz", "", integrations.BotDescription, func(t Texts) string { return t.DescriptionUz }},
	{"description_ru", "ru", integrations.BotDescription, func(t Texts) string { return t.DescriptionRu }},
}

func (s *Service) Enabled() bool {
	return s != nil && len(s.Key) == KeySize && strings.HasPrefix(s.Origin, "https://")
}

func (s *Service) client(token string) integrations.Bot {
	return integrations.Bot{Token: token, Transport: s.Transport}
}

// AppURL is the address that every button of the bot opens. A slug can change, so it holds the bot ID.
func (s *Service) AppURL(id int64) string {
	path := s.AppPath
	if path == "" {
		path = "/"
	}
	return s.Origin + path + "?bot=" + strconv.FormatInt(id, 10)
}

func (s *Service) hookURL(id string) string { return s.Origin + "/api/v1/webhooks/telegram/" + id }

const columns = `organization_id::text,store_id::text,bot_id,username,token_cipher,has_main_app,version,
 name_uz,name_ru,short_uz,short_ru,description_uz,description_ru,welcome_uz,welcome_ru,menu_text,
 coalesce(photo_media::text,''),pending,synced_at,sync_error,retry_at,default_fields`

func scan(row pgx.Row) (*Bot, error) {
	var b Bot
	err := row.Scan(&b.org, &b.shop, &b.number, &b.Username, &b.sealed, &b.HasMainApp, &b.Version,
		&b.NameUz, &b.NameRu, &b.ShortUz, &b.ShortRu, &b.DescriptionUz, &b.DescriptionRu, &b.WelcomeUz, &b.WelcomeRu, &b.Menu,
		&b.Photo, &b.Pending, &b.SyncedAt, &b.SyncError, &b.RetryAt, &b.DefaultFields)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	b.ID = strconv.FormatInt(b.number, 10)
	if b.SyncError == codeForeign {
		b.Foreign, b.SyncError = true, codeRejected
	}
	return &b, nil
}

// Load returns the bot of the store or nil. The caller must have authorized
// the store and set its tenant context.
func Load(ctx context.Context, tx pgx.Tx, org, shop string) (*Bot, error) {
	return scan(tx.QueryRow(ctx, "SELECT "+columns+" FROM tezroq.store_bots WHERE organization_id=$1 AND store_id=$2", org, shop))
}

func lock(ctx context.Context, tx pgx.Tx, org, shop string) (*Bot, error) {
	return scan(tx.QueryRow(ctx, "SELECT "+columns+" FROM tezroq.store_bots WHERE organization_id=$1 AND store_id=$2 FOR UPDATE", org, shop))
}

// LockForUse locks a store's bot until the caller's non-retried transaction
// finishes. It serializes a bounded token operation with Disconnect and Connect.
func LockForUse(ctx context.Context, tx pgx.Tx, org, shop string) (*Bot, error) {
	return lock(ctx, tx, org, shop)
}

// Find returns the connected bot with this ID or nil. It sets the tenant
// context of its store for the rest of tx, so authenticate the request before
// any use of the store.
func Find(ctx context.Context, tx pgx.Tx, id int64) (*Bot, error) {
	if _, err := tx.Exec(ctx, "SELECT set_config('app.telegram_bot',$1,true)", strconv.FormatInt(id, 10)); err != nil {
		return nil, err
	}
	b, err := scan(tx.QueryRow(ctx, "SELECT "+columns+" FROM tezroq.store_bots WHERE bot_id=$1", id))
	if b == nil || err != nil {
		return nil, err
	}
	return b, tenant.Scope(ctx, tx, b.org, b.shop)
}

// MarkRevoked records that Telegram refused the token of b. The caller holds
// the lock of LockForUse, so the token is still the one that Telegram refused.
func MarkRevoked(ctx context.Context, tx pgx.Tx, b *Bot) error {
	return dbsql.New(tx).MarkBotRevoked(ctx, dbsql.MarkBotRevokedParams{OrganizationID: b.org, StoreID: b.shop, BotID: b.number})
}

func (b *Bot) Number() int64 { return b.number }

// Store returns the organization and the store of the bot.
func (b *Bot) Store() (org, shop string) { return b.org, b.shop }

// Token opens the token. Never log or return it to a client.
func (s *Service) Token(b *Bot) (string, error) {
	if !s.Enabled() {
		return "", ErrDisabled
	}
	return open(s.Key, b.org, b.shop, b.number, b.sealed)
}

// Webhook reports whether secret came from the webhook of this bot.
func (s *Service) Webhook(b *Bot, secret string) bool {
	return s.Enabled() && subtle.ConstantTimeCompare([]byte(secret), []byte(webhookSecret(s.Key, b.org, b.shop, b.number))) == 1
}

// View completes the API form. Signing can contact the object store, so call
// it after the transaction.
func (s *Service) View(ctx context.Context, b *Bot) map[string]any {
	if b == nil {
		return map[string]any{"bot": nil, "enabled": s.Enabled(), "managed_enabled": s.ManagedEnabled()}
	}
	b.AppURL = s.AppURL(b.number)
	if b.Pending == nil {
		b.Pending = []string{}
	}
	if b.Photo != "" && s.Media != nil {
		b.PhotoURL, _ = s.Media.URL(ctx, b.org+"/"+b.shop+"/"+b.Photo+".png")
	}
	if b.DefaultFields == nil {
		b.DefaultFields = []string{}
	}
	if b.Defaults != nil {
		b.Defaults.sign(ctx, s.Media, b.org, b.shop)
	}
	return map[string]any{"bot": b, "enabled": s.Enabled()}
}

// Found is a bot that Telegram confirmed.
type Found struct {
	token string
	info  integrations.BotInfo
	live  Live
}

var tokenPattern = regexp.MustCompile(`^[1-9][0-9]{0,15}:[A-Za-z0-9_-]{30,64}$`)

// Inspect asks Telegram who the token belongs to and reads the current texts.
func (s *Service) Inspect(ctx context.Context, token string) (Found, error) {
	if !s.Enabled() {
		return Found{}, ErrDisabled
	}
	if !tokenPattern.MatchString(token) {
		return Found{}, errToken
	}
	ctx, cancel := context.WithTimeout(ctx, inspectTime)
	defer cancel()
	c := s.client(token)
	info, err := c.Me(ctx)
	if err != nil {
		return Found{}, refusal(err)
	}
	if !info.IsBot || info.ID <= 0 || info.Username == "" {
		return Found{}, errToken
	}
	if info.ID == s.Shared {
		return Found{}, Taken{}
	}
	f := Found{token: token, info: info}
	if f.live, err = readLive(ctx, c, info.ID); err != nil {
		return Found{}, refusal(err)
	}
	return f, nil
}

func refusal(err error) error {
	var e *integrations.BotError
	if errors.As(err, &e) {
		switch e.Kind {
		case integrations.BotUnauthorized:
			return errToken
		case integrations.BotLimited:
			return &api.Error{Status: 429, Code: "BOT_RATE_LIMITED"}
		}
	}
	return &api.Error{Status: 503, Code: "BOT_UNAVAILABLE"}
}

// Choice says what a new bot takes from the store data.
type Choice struct {
	Texts bool `json:"texts"`
	Photo bool `json:"photo"`
	// Confirm accepts that a bot in use loses its webhook, its menu button and
	// the chosen parts.
	Confirm bool `json:"confirm"`
	// OnlyEmpty forbids replacing an existing bot, even in a race with manual connect.
	OnlyEmpty bool `json:"-"`
	// Revision names the state of the bot that the preview showed. A change
	// after the preview needs a new confirmation.
	Revision string `json:"revision"`
}

// holder refuses a bot of another store. It reports whether this store has it.
func holder(ctx context.Context, tx pgx.Tx, id int64) (bool, error) {
	h, err := dbsql.New(tx).GetBotHolder(ctx, id)
	if err == nil && h.Taken {
		err = Taken{h.Name}
	}
	return h.Connected, err
}

// Connect saves the bot of the store and returns the bot that it replaced, if
// any. A new token of the same bot changes no texts, so it uses only the
// confirmation. The caller must have authorized a platform admin or the owner
// and set the tenant context of the store. Call Push and Release after the commit.
func (s *Service) Connect(ctx context.Context, tx pgx.Tx, org, shop string, f Found, choice Choice) (*Bot, error) {
	sealed, err := seal(s.Key, org, shop, f.info.ID, f.token)
	if err != nil {
		return nil, err
	}
	if _, err := holder(ctx, tx, f.info.ID); err != nil {
		return nil, err
	}
	if choice.Revision != "" && choice.Revision != s.revision(f) {
		return nil, errInUse
	}
	old, err := lock(ctx, tx, org, shop)
	if err != nil {
		return nil, err
	}
	if old != nil && choice.OnlyEmpty {
		return nil, errInUse
	}
	if old != nil && old.number == f.info.ID {
		if s.foreign(f.live.webhook, old.ID) && !choice.Confirm {
			return nil, errInUse
		}
		pending := union(old.Pending, itemWebhook, itemMenu)
		_, err := tx.Exec(ctx, `UPDATE tezroq.store_bots SET token_cipher=$3,token_changed_at=now(),username=$4,has_main_app=$5,
 pending=$6,sync_error='',retry_at=NULL,version=version+1 WHERE organization_id=$1 AND store_id=$2`,
			org, shop, sealed, f.info.Username, f.info.HasMainApp, pending)
		return nil, err
	}
	if f.live.used() && !choice.Confirm {
		return nil, errInUse
	}
	if old != nil {
		if err := remove(ctx, tx, org, shop); err != nil {
			return nil, err
		}
	}
	t, pending, fields := f.live.Texts, []string{itemWebhook, itemMenu}, []string{fieldMenu}
	t.Menu, t.Photo = defaultMenu, ""
	if choice.Texts || choice.Photo {
		d, err := s.readDefaults(ctx, tx, org, shop)
		if err != nil {
			return nil, err
		}
		if choice.Texts {
			t, fields = d.Texts, slices.Clone(defaultFields)
			t.WelcomeUz, t.WelcomeRu, t.Photo = "", "", ""
			// Telegram does not say if Russian has its own text, so send all of them.
			for _, x := range textItems {
				pending = append(pending, x.name)
			}
		}
		if choice.Photo && d.PhotoKind != "" {
			t.Photo, pending, fields = d.Photo, append(pending, itemPhoto), append(fields, fieldPhoto)
		}
	}
	_, err = tx.Exec(ctx, `INSERT INTO tezroq.store_bots(organization_id,store_id,bot_id,username,token_cipher,has_main_app,
 name_uz,name_ru,short_uz,short_ru,description_uz,description_ru,menu_text,photo_media,pending,default_fields)
 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,nullif($14,'')::uuid,$15,$16)`,
		org, shop, f.info.ID, f.info.Username, sealed, f.info.HasMainApp,
		t.NameUz, t.NameRu, t.ShortUz, t.ShortRu, t.DescriptionUz, t.DescriptionRu, t.Menu, t.Photo, pending, fields)
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		return nil, &api.Error{Status: 409, Code: "CONFLICT"}
	}
	return old, err
}

func remove(ctx context.Context, tx pgx.Tx, org, shop string) error {
	_, err := tx.Exec(ctx, "DELETE FROM tezroq.store_bots WHERE organization_id=$1 AND store_id=$2", org, shop)
	return err
}

// Disconnect removes the bot and returns it, or nil. Call Release after the commit.
func Disconnect(ctx context.Context, tx pgx.Tx, org, shop string) (*Bot, error) {
	old, err := lock(ctx, tx, org, shop)
	if old == nil || err != nil {
		return nil, err
	}
	return old, remove(ctx, tx, org, shop)
}

// Release removes our webhook and menu button from a bot that no store uses.
// It keeps the settings of another service that took the bot in the meantime.
func (s *Service) Release(ctx context.Context, b *Bot) bool {
	token, err := s.Token(b)
	if err != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), releaseTime)
	defer cancel()
	c := s.client(token)
	hook, err := c.Webhook(ctx)
	if err == nil && hook == s.hookURL(b.ID) {
		err = c.DeleteWebhook(ctx)
	}
	_, menu, menuErr := c.Menu(ctx)
	if menuErr == nil && menu == s.AppURL(b.number) {
		menuErr = c.SetMenu(ctx, "", "")
	}
	return errors.Join(err, menuErr) == nil
}

func union(list []string, more ...string) []string {
	out := slices.Clone(list)
	for _, item := range more {
		if !slices.Contains(out, item) {
			out = append(out, item)
		}
	}
	return out
}

// Resend marks the webhook and the menu button for the next Push.
func Resend(ctx context.Context, tx pgx.Tx, org, shop string) error {
	b, err := lock(ctx, tx, org, shop)
	if err != nil {
		return err
	}
	if b == nil {
		return ErrNotFound
	}
	_, err = tx.Exec(ctx, "UPDATE tezroq.store_bots SET pending=$3 WHERE organization_id=$1 AND store_id=$2", org, shop, union(b.Pending, itemWebhook, itemMenu))
	return err
}

func (s *Service) scoped(ctx context.Context, org, shop string, fn func(pgx.Tx) error) error {
	return transaction.WithinRetryableTx(ctx, s.DB, func(tx pgx.Tx) error {
		if err := tenant.Scope(ctx, tx, org, shop); err != nil {
			return err
		}
		return fn(tx)
	})
}

// Push delivers the pending items of an authorized store and records the
// result. It returns nil without a bot. Without a confirmation it keeps the
// webhook of another service. Call it outside a transaction.
func (s *Service) Push(ctx context.Context, org, shop string, confirmed bool) (*Bot, error) {
	// The change is already saved, so record the result even if the client is gone.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), pushTime)
	defer cancel()
	var b *Bot
	if err := s.scoped(ctx, org, shop, func(tx pgx.Tx) (err error) {
		b, err = Load(ctx, tx, org, shop)
		return err
	}); err != nil || b == nil {
		return nil, err
	}
	sent, code, retry := s.deliver(ctx, b, confirmed)
	var out *Bot
	err := s.scoped(ctx, org, shop, func(tx pgx.Tx) error {
		now, err := lock(ctx, tx, org, shop)
		if err != nil {
			return err
		}
		if now == nil || now.number != b.number {
			out = now
			return s.Describe(ctx, tx, out)
		}
		pending := slices.DeleteFunc(slices.Clone(now.Pending), func(item string) bool { return slices.Contains(sent, item) })
		if now.Version != b.Version {
			// A parallel edit can lose the race to Telegram. Send these items again.
			pending = union(now.Pending, sent...)
		}
		out, err = scan(tx.QueryRow(ctx, `UPDATE tezroq.store_bots SET pending=$3,sync_error=$4,retry_at=now()+$5::int*interval '1 second',
 username=$6,has_main_app=$7,synced_at=CASE WHEN $8 THEN now() ELSE synced_at END
 WHERE organization_id=$1 AND store_id=$2 RETURNING `+columns, org, shop, pending, code, retry, b.Username, b.HasMainApp, code != codeUnavailable && code != codeRevoked))
		if err != nil {
			return err
		}
		return s.Describe(ctx, tx, out)
	})
	return out, err
}

const (
	codeRevoked     = "BOT_TOKEN_REVOKED"
	codeLimited     = "BOT_RATE_LIMITED"
	codeRejected    = "BOT_REJECTED"
	codeUnavailable = "BOT_UNAVAILABLE"
	codeForeign     = "BOT_WEBHOOK_FOREIGN"
)

var errForeign = errors.New("another service has the webhook")

func (s *Service) foreign(webhook, id string) bool { return webhook != "" && webhook != s.hookURL(id) }

// deliver returns the delivered items, the code of the last failure and the
// seconds until a retry. It updates the facts of b that Telegram owns.
func (s *Service) deliver(ctx context.Context, b *Bot, confirmed bool) (sent []string, code string, retry *int) {
	// The recording transaction needs a part of the time.
	ctx, cancel := context.WithTimeout(ctx, pushTime-recordTime)
	defer cancel()
	token, err := s.Token(b)
	if err != nil {
		log.Print("bot token cannot be opened")
		return nil, codeRevoked, nil
	}
	c := s.client(token)
	info, err := c.Me(ctx)
	if err == nil {
		b.Username, b.HasMainApp = info.Username, info.HasMainApp
	}
	// stop reports a failure that every other item would also have.
	failed := func(err error) (stop bool) {
		if errors.Is(err, errForeign) {
			if code == "" {
				code = codeForeign
			}
			return false
		}
		var e *integrations.BotError
		if !errors.As(err, &e) {
			e = &integrations.BotError{Kind: integrations.BotRejected}
		}
		switch e.Kind {
		case integrations.BotUnauthorized:
			code = codeRevoked
			return true
		case integrations.BotUnavailable:
			code = codeUnavailable
			return true
		case integrations.BotLimited:
			code = codeLimited
			if n := int(min(e.RetryAfter, 24*time.Hour) / time.Second); retry == nil || n > *retry {
				retry = &n
			}
		default:
			if code == "" {
				code = codeRejected
			}
		}
		return false
	}
	if err != nil && failed(err) {
		return
	}
	for _, item := range b.Pending {
		if err := s.deliverItem(ctx, c, b, item, confirmed); err == nil {
			sent = append(sent, item)
		} else if failed(err) {
			break
		}
	}
	if code != codeLimited {
		retry = nil
	}
	return
}

func (s *Service) deliverItem(ctx context.Context, c integrations.Bot, b *Bot, item string, confirmed bool) error {
	switch item {
	case itemWebhook:
		// Before the first contact the owner has just confirmed the connection.
		if !confirmed && b.SyncedAt != nil {
			hook, err := c.Webhook(ctx)
			if err != nil {
				return err
			}
			if s.foreign(hook, b.ID) {
				return errForeign
			}
		}
		// Updates from before the first contact belong to the previous service.
		return c.SetWebhook(ctx, s.hookURL(b.ID), webhookSecret(s.Key, b.org, b.shop, b.number), b.SyncedAt == nil)
	case itemMenu:
		return c.SetMenu(ctx, b.Menu, s.AppURL(b.number))
	case itemPhoto:
		load := func() ([]byte, error) { return s.photo(ctx, b) }
		if b.Photo == "" {
			load = func() ([]byte, error) { return avatar(b.NameUz) }
		}
		data, err := load()
		if err != nil {
			return err
		}
		return c.SetPhoto(ctx, data)
	}
	for _, x := range textItems {
		if x.name == item {
			return c.SetText(ctx, x.kind, x.language, x.value(b.Texts))
		}
	}
	return nil
}
