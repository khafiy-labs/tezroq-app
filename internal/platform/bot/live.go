package bot

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/url"
	"slices"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Live is what Telegram has for a bot now.
type Live struct {
	Texts
	HasPhoto             bool   `json:"has_photo"`
	PhotoData            string `json:"photo_data,omitempty"`
	photoID, photoUnique string

	webhook, menu string
}

// used reports whether the bot worked before. A new bot from BotFather has
// only a name.
func (l Live) used() bool {
	return l.webhook != "" || l.menu != "" || l.HasPhoto || l.ShortUz+l.ShortRu+l.DescriptionUz+l.DescriptionRu != ""
}

func readLive(ctx context.Context, c integrations.Bot, id int64) (Live, error) {
	var l Live
	var err error
	for _, x := range []struct {
		kind   integrations.BotText
		uz, ru *string
	}{
		{integrations.BotName, &l.NameUz, &l.NameRu},
		{integrations.BotShort, &l.ShortUz, &l.ShortRu},
		{integrations.BotDescription, &l.DescriptionUz, &l.DescriptionRu},
	} {
		if *x.uz, err = c.Text(ctx, x.kind, ""); err != nil {
			return l, err
		}
		if *x.ru, err = c.Text(ctx, x.kind, "ru"); err != nil {
			return l, err
		}
		// Without a Russian text Telegram returns the common one.
		if *x.ru == *x.uz {
			*x.ru = ""
		}
	}
	if l.webhook, err = c.Webhook(ctx); err != nil {
		return l, err
	}
	if l.Menu, l.menu, err = c.Menu(ctx); err != nil {
		return l, err
	}
	photo, err := c.ProfilePhoto(ctx, id)
	l.HasPhoto, l.photoID, l.photoUnique = photo.Has, photo.FileID, photo.UniqueID
	var e *integrations.BotError
	if errors.As(err, &e) && e.Kind == integrations.BotRejected {
		// An unknown photo counts as a photo, so nobody loses it without a question.
		return l, nil
	}
	return l, err
}

// revision names the state that Telegram has. The key hides the address of a
// foreign webhook, because it can hold a secret.
func (s *Service) revision(f Found) string {
	l := f.live
	return hex.EncodeToString(derive(s.Key, "live", strconv.FormatInt(f.info.ID, 10), l.webhook, l.menu, strconv.FormatBool(l.HasPhoto), l.photoUnique,
		l.Menu, l.NameUz, l.NameRu, l.ShortUz, l.ShortRu, l.DescriptionUz, l.DescriptionRu))
}

func host(address string) string {
	u, err := url.Parse(address)
	if err != nil {
		return ""
	}
	return u.Hostname()
}

// Preview shows what Connect replaces and what the store data gives. The
// caller must have set the tenant context of the store.
func (s *Service) Preview(ctx context.Context, tx pgx.Tx, org, shop string, f Found) (*Preview, error) {
	connected, err := holder(ctx, tx, f.info.ID)
	if err != nil {
		return nil, err
	}
	d, err := s.readDefaults(ctx, tx, org, shop)
	return &Preview{Username: f.info.Username, Connected: connected, InUse: f.live.used(), HasWebhook: f.live.webhook != "",
		ForeignWebhook: s.foreign(f.live.webhook, strconv.FormatInt(f.info.ID, 10)), WebhookHost: host(f.live.webhook), Revision: s.revision(f),
		Current: f.live, Defaults: d, org: org, shop: shop}, err
}

type Preview struct {
	Username string `json:"username"`
	// Connected means that this store already has the bot.
	Connected  bool `json:"connected"`
	InUse      bool `json:"in_use"`
	HasWebhook bool `json:"has_webhook"`
	// ForeignWebhook means that another service gets the updates of the bot.
	ForeignWebhook bool `json:"foreign_webhook"`
	// WebhookHost is only the host, because the full address can hold a secret.
	WebhookHost string `json:"webhook_host"`
	// Revision goes back in Choice.
	Revision string   `json:"revision"`
	Current  Live     `json:"current"`
	Defaults Defaults `json:"defaults"`

	org, shop string
}

// Sign adds the address of the logo. Call it after the transaction.
func (p *Preview) Sign(ctx context.Context, media store.Objects) {
	p.Defaults.sign(ctx, media, p.org, p.shop)
}

// PreviewPhoto runs only after the holder and tenant preview transaction succeeds.
// Never return a Telegram URL or token. A denied/unknown image stays optional.
func (s *Service) PreviewPhoto(ctx context.Context, f Found, p *Preview) {
	if f.live.photoID == "" || p == nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	raw, err := s.client(f.token).Thumbnail(ctx, f.live.photoID)
	if err == nil {
		p.Current.PhotoData = "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(raw)
	}
}

func (d *Defaults) sign(ctx context.Context, media store.Objects, org, shop string) {
	if d.Photo != "" && media != nil {
		d.PhotoURL, _ = media.URL(ctx, org+"/"+shop+"/"+d.Photo+".png")
	}
}

// Compare reads the bot from Telegram and names the items that differ from the
// saved ones. Telegram gives no way to compare the photo.
func (s *Service) Compare(ctx context.Context, b *Bot) (map[string]any, error) {
	token, err := s.Token(b)
	if errors.Is(err, ErrDisabled) {
		return nil, err
	}
	if err != nil {
		return nil, &api.Error{Status: 409, Code: codeRevoked}
	}
	ctx, cancel := context.WithTimeout(ctx, inspectTime)
	defer cancel()
	l, err := readLive(ctx, s.client(token), b.number)
	if err != nil {
		if err = refusal(err); err == error(errToken) {
			err = &api.Error{Status: 409, Code: codeRevoked}
		}
		return nil, err
	}
	return map[string]any{"current": l, "differs": s.differs(b, l)}, nil
}

func (s *Service) differs(b *Bot, l Live) []string {
	out := []string{}
	if l.webhook != s.hookURL(b.ID) {
		out = append(out, itemWebhook)
	}
	if l.Menu != b.Menu || l.menu != s.AppURL(b.number) {
		out = append(out, itemMenu)
	}
	saved := b.Texts
	for _, x := range [][2]*string{{&saved.NameUz, &saved.NameRu}, {&saved.ShortUz, &saved.ShortRu}, {&saved.DescriptionUz, &saved.DescriptionRu}} {
		if *x[0] == *x[1] {
			*x[1] = ""
		}
	}
	for _, x := range textItems {
		if x.value(saved) != x.value(l.Texts) {
			out = append(out, x.name)
		}
	}
	return out
}

// resendable reports whether Push can deliver item for b.
func resendable(b *Bot, item string) bool {
	if item == itemPhoto {
		return b.Photo != "" || slices.Contains(b.DefaultFields, fieldPhoto)
	}
	return item == itemWebhook || item == itemMenu || slices.ContainsFunc(textItems, func(x textItem) bool { return x.name == item })
}
