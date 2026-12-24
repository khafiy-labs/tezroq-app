package bot

import (
	"context"
	"slices"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

const (
	limitName        = 64
	limitShort       = 120
	limitDescription = 512
)

// Photos that the store data can give.
const (
	photoLogo     = "logo"
	photoInitials = "initials"
)

// Defaults are the values that the store data gives now.
type Defaults struct {
	Texts
	// PhotoKind is empty when the logo is an outside address. An avatar with
	// initials must not replace such a logo.
	PhotoKind string `json:"photo"`
	PhotoURL  string `json:"photo_url"`
}

func (s *Service) defaults(b store.Brand) Defaults {
	name := strings.TrimSpace(b.Name)
	d := Defaults{PhotoKind: photoInitials, Texts: Texts{
		NameUz: cut(name, limitName), Menu: defaultMenu, Photo: b.Logo,
		WelcomeUz: Greeting(name, false, s.Chat), WelcomeRu: Greeting(name, true, s.Chat),
	}}
	switch {
	case b.Logo != "":
		d.PhotoKind = photoLogo
	case b.Linked:
		d.PhotoKind = ""
	}
	// The store has one description, so every language shows it.
	if text := strings.TrimSpace(b.Description); text != "" {
		d.ShortUz, d.DescriptionUz = cut(text, limitShort), cut(text, limitDescription)
		return d
	}
	uz := name + " — onlayn do‘kon. Mahsulotlarni ko‘ring va buyurtma bering."
	ru := name + " — онлайн-магазин. Смотрите товары и оформляйте заказы."
	d.ShortUz, d.DescriptionUz = cut(uz, limitShort), cut(uz, limitDescription)
	d.ShortRu, d.DescriptionRu = cut(ru, limitShort), cut(ru, limitDescription)
	return d
}

func (s *Service) readDefaults(ctx context.Context, tx pgx.Tx, org, shop string) (Defaults, error) {
	b, err := store.ReadBrand(ctx, tx, org, shop)
	return s.defaults(b), err
}

// Describe adds the defaults of the store to b. It accepts nil.
func (s *Service) Describe(ctx context.Context, tx pgx.Tx, b *Bot) error {
	if b == nil {
		return nil
	}
	d, err := s.readDefaults(ctx, tx, b.org, b.shop)
	b.Defaults = &d
	return err
}

// Greeting is the answer to /start of a store without its own text. It names
// the chat only when the bot delivers messages to the store.
func Greeting(name string, russian, chat bool) string {
	if russian {
		text := "Здравствуйте! Добро пожаловать в магазин «" + name + "». Здесь вы можете посмотреть товары, узнать цены и оформить заказ. "
		if chat {
			text += "Если у вас есть вопрос по заказу, напишите магазину в этом боте. "
		}
		return text + "Чтобы начать, нажмите кнопку «Открыть магазин»."
	}
	text := "Assalomu alaykum! " + name + " do‘koniga xush kelibsiz. Bu yerda mahsulotlarimizni ko‘rishingiz, narxlar bilan tanishishingiz va buyurtma berishingiz mumkin. "
	if chat {
		text += "Buyurtmangizga oid savol bo‘lsa, shu bot orqali do‘kon bilan bog‘laning. "
	}
	return text + "Boshlash uchun «Do‘konni ochish» tugmasini bosing."
}

// cut shortens text to limit characters. It ends at a full sentence, or at a
// word when the first sentence is too long.
func cut(text string, limit int) string {
	r := []rune(text)
	if len(r) <= limit {
		return text
	}
	for i := limit; i > 0; i-- {
		if strings.ContainsRune(".!?…", r[i-1]) && unicode.IsSpace(r[i]) {
			return string(r[:i])
		}
	}
	end := limit - 1
	for i := end; i > 0; i-- {
		if unicode.IsSpace(r[i]) {
			end = i
			break
		}
	}
	return strings.TrimRightFunc(string(r[:end]), func(c rune) bool { return unicode.IsSpace(c) || strings.ContainsRune(",;:—-", c) }) + "…"
}

// Fields that can hold a default. A default welcome text is an empty one.
const (
	fieldMenu  = "menu_text"
	fieldPhoto = "photo"
)

var defaultFields = []string{"name_uz", "name_ru", "short_uz", "short_ru", "description_uz", "description_ru", fieldMenu}

func (t Texts) field(name string) string {
	if name == fieldMenu {
		return t.Menu
	}
	for _, x := range textItems {
		if x.name == name {
			return x.value(t)
		}
	}
	return ""
}

// classify returns the fields with a default after a change from old to b. A
// field that did not change keeps its state.
func classify(b *Bot, old Texts, d Defaults) []string {
	fields := slices.Clone(b.DefaultFields)
	mark := func(name string, standard bool) {
		fields = slices.DeleteFunc(fields, func(f string) bool { return f == name })
		if standard {
			fields = append(fields, name)
		}
	}
	for _, name := range defaultFields {
		if value := b.field(name); value != old.field(name) {
			mark(name, value == d.field(name))
		}
	}
	if b.Photo != old.Photo {
		mark(fieldPhoto, d.PhotoKind != "" && b.Photo == d.Photo)
	}
	return fields
}
