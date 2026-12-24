package bot

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type handler struct {
	*Service
	stores store.Handler
}

// Register mounts the public bot lookup and the routes of the seller admin.
func Register(r chi.Router, stores store.Handler, bots *Service) {
	h := handler{bots, stores}
	r.Get("/api/v1/shop-bots/{bot_id}", api.NewLimiter(64).Wrap("bot", "BOTS_BUSY", h.lookup))
	r.Get("/api/v1/stores/{store_id}/bot", h.get)
	r.Patch("/api/v1/stores/{store_id}/bot", h.edit)
	h.registerOwner(r)
	r.Get("/api/v1/stores/{store_id}/bot/telegram", api.NewLimiter(8).Wrap("bot-compare", "BOTS_BUSY", h.compare))
}

var idPattern = regexp.MustCompile(`^[1-9][0-9]{0,15}$`)

// ParseID returns zero for text that is not a bot ID.
func ParseID(text string) int64 {
	if !idPattern.MatchString(text) {
		return 0
	}
	id, _ := strconv.ParseInt(text, 10, 64)
	return id
}

// lookup returns only the public slug.
func (h handler) lookup(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id := ParseID(chi.URLParam(r, "bot_id"))
	if id == 0 {
		store.Fail(w, ErrNotFound)
		return
	}
	var slug string
	err := pgx.BeginFunc(ctx, h.DB, func(tx pgx.Tx) error {
		b, err := Find(ctx, tx, id)
		if err != nil {
			return err
		}
		if b == nil {
			return ErrNotFound
		}
		return tx.QueryRow(ctx, "SELECT slug FROM tezroq.stores WHERE organization_id=$1 AND id=$2", b.org, b.shop).Scan(&slug)
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]string{"slug": slug})
}

// seller authorizes action in the store of the path.
func (h handler) seller(r *http.Request, write bool, action access.Action, fn func(tx pgx.Tx, user string, s *login.Seller) error) error {
	_, err := h.stores.SellerTx(r, write, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		if chi.URLParam(r, "store_id") != s.StoreID {
			return nil, &api.Error{Status: 404, Code: "STORE_NOT_FOUND"}
		}
		if err := store.Active(r.Context(), tx, user, s, action); err != nil {
			return nil, err
		}
		return nil, fn(tx, user, s)
	})
	return err
}

func (h handler) get(w http.ResponseWriter, r *http.Request) {
	var b *Bot
	err := h.seller(r, false, access.StoreRead, func(tx pgx.Tx, _ string, s *login.Seller) (err error) {
		if b, err = Load(r.Context(), tx, s.OrganizationID, s.StoreID); err != nil {
			return err
		}
		return h.Describe(r.Context(), tx, b)
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, h.View(r.Context(), b))
}

// compare changes nothing. The seller decides what to send again.
func (h handler) compare(w http.ResponseWriter, r *http.Request) {
	var b *Bot
	err := h.seller(r, false, access.StoreSettingsUpdate, func(tx pgx.Tx, _ string, s *login.Seller) (err error) {
		if b, err = Load(r.Context(), tx, s.OrganizationID, s.StoreID); err == nil && b == nil {
			err = ErrNotFound
		}
		return err
	})
	var out map[string]any
	if err == nil {
		out, err = h.Compare(r.Context(), b)
	}
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, out)
}

// change holds the fields of an edit. Nil keeps the current value.
type change struct {
	Expected      *int64  `json:"expected_version"`
	NameUz        *string `json:"name_uz"`
	NameRu        *string `json:"name_ru"`
	ShortUz       *string `json:"short_uz"`
	ShortRu       *string `json:"short_ru"`
	DescriptionUz *string `json:"description_uz"`
	DescriptionRu *string `json:"description_ru"`
	WelcomeUz     *string `json:"welcome_uz"`
	WelcomeRu     *string `json:"welcome_ru"`
	Menu          *string `json:"menu_text"`
	Photo         *string `json:"photo_media"`
	// DefaultPhoto takes the logo of the store, or an avatar with its initials.
	DefaultPhoto bool `json:"default_photo"`
	// Apply names saved items that Telegram must get again.
	Apply []string `json:"apply"`
}

var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

func invalid(field string) error {
	return &api.Error{Status: 422, Code: "INVALID_BOT", Field: field}
}

// apply changes t and returns the items that Telegram must get. The welcome
// text stays here, so it needs no delivery.
func (c change) apply(t *Texts) ([]string, error) {
	if c.Expected == nil {
		return nil, invalid("expected_version")
	}
	var items []string
	for _, f := range []struct {
		name, item string
		from       *string
		to         *string
		min, max   int
		lines      bool
	}{
		{"name_uz", "name_uz", c.NameUz, &t.NameUz, 1, limitName, false},
		{"name_ru", "name_ru", c.NameRu, &t.NameRu, 0, limitName, false},
		{"short_uz", "short_uz", c.ShortUz, &t.ShortUz, 0, limitShort, true},
		{"short_ru", "short_ru", c.ShortRu, &t.ShortRu, 0, limitShort, true},
		{"description_uz", "description_uz", c.DescriptionUz, &t.DescriptionUz, 0, limitDescription, true},
		{"description_ru", "description_ru", c.DescriptionRu, &t.DescriptionRu, 0, limitDescription, true},
		{"welcome_uz", "", c.WelcomeUz, &t.WelcomeUz, 0, 1000, true},
		{"welcome_ru", "", c.WelcomeRu, &t.WelcomeRu, 0, 1000, true},
		{"menu_text", itemMenu, c.Menu, &t.Menu, 1, 32, false},
	} {
		if f.from == nil {
			continue
		}
		value := strings.TrimSpace(strings.ReplaceAll(*f.from, "\r\n", "\n"))
		n := utf8.RuneCountInString(value)
		if n < f.min || n > f.max || strings.ContainsFunc(value, func(r rune) bool { return unicode.IsControl(r) && !(f.lines && r == '\n') }) {
			return nil, invalid(f.name)
		}
		if value == *f.to {
			continue
		}
		*f.to = value
		if f.item != "" {
			items = append(items, f.item)
		}
	}
	if c.Photo != nil && *c.Photo != t.Photo {
		if !uuidPattern.MatchString(*c.Photo) {
			return nil, invalid("photo_media")
		}
		t.Photo = *c.Photo
		items = append(items, itemPhoto)
	}
	return items, nil
}

func (h handler) edit(w http.ResponseWriter, r *http.Request) {
	var input change
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16))
	dec.DisallowUnknownFields()
	if dec.Decode(&input) != nil || dec.Decode(new(any)) != io.EOF {
		store.Fail(w, &api.Error{Status: 400, Code: "INVALID_JSON"})
		return
	}
	var org, shop string
	// Sending the webhook again can take the bot from another service.
	confirmed, action := slices.Contains(input.Apply, itemWebhook), access.StoreSettingsUpdate
	if confirmed {
		action = access.StoreBotManage
	}
	err := h.seller(r, true, action, func(tx pgx.Tx, user string, s *login.Seller) error {
		org, shop = s.OrganizationID, s.StoreID
		if !h.Enabled() {
			return ErrDisabled
		}
		return h.save(r.Context(), tx, user, org, shop, input)
	})
	var b *Bot
	if err == nil {
		b, err = h.Push(r.Context(), org, shop, confirmed)
	}
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, h.View(r.Context(), b))
}

func (s *Service) save(ctx context.Context, tx pgx.Tx, user, org, shop string, input change) error {
	b, err := lock(ctx, tx, org, shop)
	if err != nil {
		return err
	}
	if b == nil {
		return ErrNotFound
	}
	old := b.Texts
	items, err := input.apply(&b.Texts)
	if err != nil {
		return err
	}
	if *input.Expected != b.Version {
		return &api.Error{Status: 409, Code: "STALE_BOT", Field: "expected_version"}
	}
	for _, item := range input.Apply {
		if !resendable(b, item) {
			return invalid("apply")
		}
		items = append(items, item)
	}
	d, err := s.readDefaults(ctx, tx, org, shop)
	if err != nil {
		return err
	}
	if input.DefaultPhoto {
		if input.Photo != nil || d.PhotoKind == "" {
			return invalid("default_photo")
		}
		b.Photo = d.Photo
	}
	t := b.Texts
	fields := classify(b, old, d)
	if input.DefaultPhoto {
		items = append(items, itemPhoto)
		fields = union(fields, fieldPhoto)
	}
	// The avatar shows the initials of the bot name.
	if t.Photo == "" && initials(t.NameUz) != initials(old.NameUz) && slices.Contains(fields, fieldPhoto) {
		items = append(items, itemPhoto)
	}
	if t == old && len(items) == 0 {
		return nil
	}
	if t.Photo != old.Photo && !input.DefaultPhoto {
		err := store.AttachMedia(ctx, tx, org, shop, user, []string{t.Photo})
		if errors.Is(err, store.ErrMediaUnavailable) {
			return invalid("photo_media")
		}
		if err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, `UPDATE tezroq.store_bots SET version=version+CASE WHEN $15 THEN 1 ELSE 0 END,pending=$3,name_uz=$4,name_ru=$5,short_uz=$6,short_ru=$7,
 description_uz=$8,description_ru=$9,welcome_uz=$10,welcome_ru=$11,menu_text=$12,photo_media=nullif($13,'')::uuid,default_fields=$14
 WHERE organization_id=$1 AND store_id=$2`, org, shop, union(b.Pending, items...),
		t.NameUz, t.NameRu, t.ShortUz, t.ShortRu, t.DescriptionUz, t.DescriptionRu, t.WelcomeUz, t.WelcomeRu, t.Menu, t.Photo, fields, t != old || input.DefaultPhoto)
	return err
}
