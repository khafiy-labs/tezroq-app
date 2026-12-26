// Package onboarding reserves branded addresses and guides the store owner
// through the existing bot connection. It never creates a bot or issues DNS.
package onboarding

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"golang.org/x/text/unicode/norm"
)

var labelPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`)
var hostLabel = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
var botName = regexp.MustCompile(`^[A-Za-z0-9_]{5,32}$`)

func validLabel(s string) bool { return labelPattern.MatchString(s) && !strings.Contains(s, "--") }

var reserved = map[string]bool{}

func init() {
	for _, s := range strings.Fields("www admin api platform mail status app login auth support help static assets cdn docs blog shop store shops stores savdo tezroq dashboard billing payment payments webhook webhooks ns1 ns2 smtp imap ftp localhost dev test staging demo monitor health " +
		// Other services on the base domain osonroq.uz, and the names of the brand.
		"control cyrus fayl kartograf pdf media files studio converter osonroq selgo") {
		reserved[s] = true
	}
}

// Domain validates deployment configuration, not arbitrary request input.
// An empty value deliberately turns off the optional flow.
func Domain(base, origin string) (string, error) {
	if base == "" {
		return "", nil
	}
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || len(base) > 189 || base != strings.ToLower(base) {
		return "", errors.New("invalid STORE_BASE_DOMAIN")
	}
	parts := strings.Split(base, ".")
	if len(parts) < 2 {
		return "", errors.New("invalid STORE_BASE_DOMAIN")
	}
	for _, p := range parts {
		if !hostLabel.MatchString(p) {
			return "", errors.New("invalid STORE_BASE_DOMAIN")
		}
	}
	if regexp.MustCompile(`^[0-9]+$`).MatchString(parts[len(parts)-1]) {
		return "", errors.New("invalid STORE_BASE_DOMAIN")
	}
	return base, nil
}

var cyrillic = map[rune]string{'а': "a", 'б': "b", 'в': "v", 'г': "g", 'д': "d", 'е': "e", 'ё': "yo", 'ж': "zh", 'з': "z", 'и': "i", 'й': "y", 'к': "k", 'л': "l", 'м': "m", 'н': "n", 'о': "o", 'п': "p", 'р': "r", 'с': "s", 'т': "t", 'у': "u", 'ф': "f", 'х': "x", 'ц': "ts", 'ч': "ch", 'ш': "sh", 'щ': "sh", 'ы': "y", 'э': "e", 'ю': "yu", 'я': "ya", 'ў': "o", 'қ': "q", 'ғ': "g", 'ҳ': "h", 'ъ': "", 'ь': ""}

// Suggest uses the name only as a suggestion; the owner chooses the address.
func Suggest(name string) string {
	var b strings.Builder
	separator := false
	for _, r := range strings.ToLower(name) {
		if unicode.Is(unicode.Latin, r) && r > 127 {
			v := []rune(norm.NFD.String(string(r)))
			if len(v) > 0 {
				r = v[0]
			}
		}
		if unicode.Is(unicode.Mn, r) || strings.ContainsRune("ʻʼ’‘'`", r) {
			continue
		}
		v, ok := cyrillic[r]
		if !ok && (r >= 'a' && r <= 'z' || r >= '0' && r <= '9') {
			v = string(r)
			ok = true
		}
		if !ok {
			separator = b.Len() > 0
			continue
		}
		if v == "" {
			continue
		}
		if separator && b.Len() > 0 {
			b.WriteByte('-')
		}
		separator = false
		b.WriteString(v)
		if b.Len() >= 60 {
			break
		}
	}
	s := strings.Trim(b.String(), "-")
	if len(s) > 60 {
		s = strings.TrimRight(s[:60], "-")
	}
	if len(s) < 3 || reserved[s] {
		s = strings.Trim(s+"-shop", "-")
	}
	if !validLabel(s) || reserved[s] {
		s = "my-shop"
	}
	return s
}

type State struct {
	Enabled      bool     `json:"enabled"`
	Required     bool     `json:"required"`
	Domain       string   `json:"domain"`
	Slug         string   `json:"slug"`
	Suggested    string   `json:"suggested"`
	AddressSet   bool     `json:"address_set"`
	Complete     bool     `json:"complete"`
	Skipped      bool     `json:"skipped"`
	Available    *bool    `json:"available,omitempty"`
	Availability string   `json:"availability,omitempty"`
	Alternatives []string `json:"alternatives"`
	BotUsername  string   `json:"bot_username,omitempty"`
	BotReady     bool     `json:"bot_ready"`
	MainApp      bool     `json:"main_app"`
	PublicURL    string   `json:"public_url,omitempty"`
}
type handler struct {
	stores        store.Handler
	base, central string
	botEnabled    bool
}
type input struct {
	Action string `json:"action"`
	Slug   string `json:"slug,omitempty"`
}

func problem(status int, code string) error { return &api.Error{Status: status, Code: code} }

// Register has one owner-only resource. Old clients' setup contracts do not change.
func Register(r chi.Router, stores store.Handler, base, central string, botEnabled bool) {
	h := handler{stores, base, central, botEnabled}
	path := "/api/v1/stores/{store_id}/onboarding"
	slots := api.NewLimiter(32)
	r.Get(path, slots.Wrap("onboarding", "", h.serve))
	r.Post(path, slots.Wrap("onboarding", "", h.serve))
	r.Get(path+"/v2", slots.Wrap("onboarding", "", h.serve))
	r.Post(path+"/v2", slots.Wrap("onboarding", "", h.serve))
}

func (h handler) serve(w http.ResponseWriter, r *http.Request) {
	write := r.Method == http.MethodPost
	var in input
	if write {
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		d.DisallowUnknownFields()
		if d.Decode(&in) != nil || d.Decode(new(any)) != io.EOF {
			store.Fail(w, problem(400, "INVALID_JSON"))
			return
		}
	}
	h.stores.SellerStatus(w, r, write, 200, func(tx pgx.Tx, user string, s *login.Seller) (out any, err error) {
		defer func() {
			if state, ok := out.(State); ok && !strings.HasSuffix(r.URL.Path, "/v2") {
				state.PublicURL = ""
				out = state
			}
		}()
		ctx := r.Context()
		if s.StoreID != chi.URLParam(r, "store_id") {
			return nil, problem(404, "STORE_NOT_FOUND")
		}
		if err := store.Active(ctx, tx, user, s, access.StoreBotManage); err != nil {
			return nil, err
		}
		member, err := access.Load(ctx, tx, s.OrganizationID, s.StoreID, user)
		if err != nil {
			return nil, err
		}
		if member.Role != "owner" || member.Support {
			return nil, problem(403, "FORBIDDEN")
		}
		q := dbsql.New(tx)
		// Lock the same store row used by the legacy settings update, before reading
		// or changing onboarding. Cross-store claims meet at the unique registry.
		if write {
			if h.base == "" {
				return nil, problem(503, "ADDRESS_DISABLED")
			}
			if _, err = q.LockStoreAddress(ctx, dbsql.LockStoreAddressParams{OrganizationID: s.OrganizationID, StoreID: s.StoreID}); err != nil {
				return nil, err
			}
		}
		row, err := q.GetStore(ctx, dbsql.GetStoreParams{OrganizationID: s.OrganizationID, ID: s.StoreID})
		if err != nil {
			return nil, err
		}
		state, err := h.read(ctx, q, row.OrganizationID, row.StoreID, row.Name, row.Slug)
		if err != nil {
			return nil, err
		}
		if !write {
			// The unsaved name is only a preview. It cannot claim an address or change the store.
			if raw := r.URL.Query().Get("name"); raw != "" && h.base != "" && !state.AddressSet {
				name := strings.TrimSpace(raw)
				if name == "" || utf8.RuneCountInString(raw) > 120 || strings.ContainsFunc(raw, unicode.IsControl) {
					return nil, problem(422, "INVALID_SETTING")
				}
				state.Suggested = Suggest(name)
			}
			if h.base != "" && r.URL.Query().Has("slug") {
				err = h.check(ctx, q, &state, r.URL.Query().Get("slug"))
			}
			return state, err
		}
		switch in.Action {
		case "claim":
			// The caller can choose a name for an older store from settings as well.
			candidate := strings.ToLower(strings.TrimSpace(in.Slug))
			if state.AddressSet {
				if candidate == state.Slug {
					return state, nil
				}
				return nil, problem(409, "ADDRESS_LOCKED")
			}
			if !h.allowed(candidate) {
				return nil, problem(422, "ADDRESS_INVALID")
			}
			if candidate != state.Slug {
				if err = store.SetAddress(ctx, tx, row.OrganizationID, row.StoreID, candidate); err != nil {
					var pg *pgconn.PgError
					if errors.As(err, &pg) && pg.Code == "23505" {
						return nil, problem(409, "ADDRESS_TAKEN")
					}
					return nil, err
				}
			}
			if err = q.NewStoreOnboarding(ctx, dbsql.NewStoreOnboardingParams{OrganizationID: row.OrganizationID, StoreID: row.StoreID}); err != nil {
				return nil, err
			}
			if _, err = q.ClaimStoreAddress(ctx, dbsql.ClaimStoreAddressParams{OrganizationID: row.OrganizationID, StoreID: row.StoreID}); err != nil {
				return nil, err
			}
			row.Slug = candidate
		case "skip", "finish":
			if in.Slug != "" {
				return nil, problem(422, "INVALID_ACTION")
			}
			if !state.AddressSet {
				return nil, problem(409, "ADDRESS_REQUIRED")
			}
			if state.Complete {
				return state, nil
			}
			if in.Action == "finish" && !state.BotReady {
				return nil, problem(409, "BOT_NOT_READY")
			}
			if _, err = q.FinishStoreOnboarding(ctx, dbsql.FinishStoreOnboardingParams{OrganizationID: row.OrganizationID, StoreID: row.StoreID, Skipped: in.Action == "skip"}); err != nil {
				return nil, err
			}
		default:
			return nil, problem(422, "INVALID_ACTION")
		}
		return h.read(ctx, q, row.OrganizationID, row.StoreID, row.Name, row.Slug)
	})
}

func (h handler) allowed(s string) bool {
	return validLabel(s) && !reserved[s] && s+"."+h.base != h.central
}

func (h handler) read(ctx context.Context, q *dbsql.Queries, org, shop, name, slug string) (State, error) {
	state := State{Enabled: h.base != "", Domain: h.base, Slug: slug, Suggested: Suggest(name), Alternatives: []string{}}
	d, err := q.GetStoreOnboarding(ctx, dbsql.GetStoreOnboardingParams{OrganizationID: org, StoreID: shop})
	if err == nil {
		state.Required = true
		state.AddressSet = d.AddressAt != nil
		state.Complete = d.TelegramAt != nil
		state.Skipped = d.TelegramSkipped
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return state, err
	}
	b, err := q.OnboardingBot(ctx, dbsql.OnboardingBotParams{OrganizationID: org, StoreID: shop})
	if err == nil {
		state.BotUsername = b.Username
		state.BotReady = b.Ready && h.botEnabled
		state.MainApp = b.HasMainApp
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return state, err
	}
	sales, err := q.GetSalesState(ctx, dbsql.GetSalesStateParams{OrganizationID: org, StoreID: shop})
	if err != nil {
		return state, err
	}
	state.PublicURL = h.publicURL(state, sales.State)

	return state, nil
}

// publicURL uses the authorized store's own state only. An existing bot
// with a ready menu gets its Telegram link, not an unrelated saved URL.
func (h handler) publicURL(state State, sale string) string {
	if sale != store.Live || !state.BotReady || !botName.MatchString(state.BotUsername) {
		return ""
	}
	if state.Enabled && state.AddressSet && h.allowed(state.Slug) {
		return "https://" + state.Slug + "." + state.Domain
	}
	link := "https://t.me/" + state.BotUsername
	if state.MainApp && validLabel(state.Slug) {
		link += "?startapp=" + url.QueryEscape(state.Slug)
	}
	return link
}

func (h handler) check(ctx context.Context, q *dbsql.Queries, state *State, raw string) error {
	s := strings.ToLower(strings.TrimSpace(raw))
	available := false
	state.Available = &available
	state.Availability = "invalid"
	if h.allowed(s) {
		state.Availability = "taken"
		if s == state.Slug {
			available = true
		} else {
			var err error
			available, err = q.AvailableStoreAddress(ctx, s)
			if err != nil {
				return err
			}
		}
	}
	if available {
		state.Availability = "available"
		return nil
	}
	base := state.Suggested
	if len(base) > 57 {
		base = strings.TrimRight(base[:57], "-")
	}
	seen := map[string]bool{}
	for _, candidate := range []string{base, base + "-2", base + "-3", base + "-4", state.Slug} {
		if seen[candidate] {
			continue
		}
		seen[candidate] = true
		if len(state.Alternatives) == 3 {
			break
		}
		if candidate == s || !h.allowed(candidate) {
			continue
		}
		ok := candidate == state.Slug
		if !ok {
			var err error
			ok, err = q.AvailableStoreAddress(ctx, candidate)
			if err != nil {
				return err
			}
		}
		if ok {
			state.Alternatives = append(state.Alternatives, candidate)
		}
	}
	return nil
}
