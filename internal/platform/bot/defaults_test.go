package bot

import (
	"bytes"
	"image/jpeg"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

func TestCut(t *testing.T) {
	for _, c := range []struct {
		text, want string
		limit      int
	}{
		{"Qisqa matn", "Qisqa matn", 10},
		{"Birinchi gap. Ikkinchi gap uzun.", "Birinchi gap.", 20},
		{"Birinchi gap. Ikkinchi gap uzun.", "Birinchi gap.", 13},
		{"Narxi 3.5 mingdan boshlanadi", "Narxi 3.5…", 12},
		{"Kiyim, poyabzal, sumka", "Kiyim…", 10},
		{"Bittauzunso‘z", "Bittau…", 7},
	} {
		if got := cut(c.text, c.limit); got != c.want || utf8.RuneCountInString(got) > c.limit {
			t.Errorf("%q %d: %q", c.text, c.limit, got)
		}
	}
}

func TestDefaults(t *testing.T) {
	s := &Service{}
	d := s.defaults(store.Brand{Name: "Atlas"})
	if d.NameUz != "Atlas" || d.NameRu != "" || d.Menu != "Do‘konni ochish" || d.PhotoKind != photoInitials ||
		d.ShortUz != "Atlas — onlayn do‘kon. Mahsulotlarni ko‘ring va buyurtma bering." || !strings.Contains(d.DescriptionRu, "онлайн-магазин") {
		t.Fatalf("%+v", d)
	}
	if strings.Contains(d.WelcomeUz, "savol") || strings.Contains(d.WelcomeRu, "вопрос") {
		t.Fatal("the greeting offers a chat that is off")
	}
	s.Chat = true
	if d = s.defaults(store.Brand{Name: "Atlas"}); !strings.Contains(d.WelcomeUz, "savol") || !strings.Contains(d.WelcomeRu, "вопрос") {
		t.Fatal("the greeting does not name the chat")
	}
	d = s.defaults(store.Brand{Name: strings.Repeat("я", 120), Description: strings.Repeat("Matn. ", 25), Logo: "logo-id"})
	for text, limit := range map[string]int{d.NameUz: limitName, d.ShortUz: limitShort, d.DescriptionUz: limitDescription, d.WelcomeUz: 1000, d.WelcomeRu: 1000} {
		if n := utf8.RuneCountInString(text); n == 0 || n > limit {
			t.Errorf("%d characters of %d", n, limit)
		}
	}
	if !strings.HasSuffix(d.ShortUz, "Matn.") || d.ShortRu != "" || d.PhotoKind != photoLogo || d.Photo != "logo-id" {
		t.Fatalf("%+v", d)
	}
	if d = s.defaults(store.Brand{Name: "Atlas", Linked: true}); d.PhotoKind != "" {
		t.Fatal("an avatar replaces an outside logo")
	}
}

func TestClassify(t *testing.T) {
	d := (&Service{}).defaults(store.Brand{Name: "Atlas", Logo: "logo"})
	old := Texts{NameUz: "Eski", ShortUz: d.ShortUz, Menu: "Ochish"}
	b := &Bot{Texts: old, DefaultFields: []string{"short_uz", "menu_text"}}
	b.NameUz, b.ShortUz, b.Photo = "Atlas", "Meniki", "logo"
	// The menu text differs from the default now, but nobody changed it.
	if got := classify(b, old, d); !slices.Equal(got, []string{"menu_text", "name_uz", "photo"}) {
		t.Fatal(got)
	}
	b.Photo = "other"
	if got := classify(b, old, d); slices.Contains(got, "photo") {
		t.Fatal(got)
	}
}

func TestDiffers(t *testing.T) {
	s := &Service{Origin: "https://app.example.org"}
	b := &Bot{ID: "77", number: 77, Texts: Texts{NameUz: "Atlas", NameRu: "Atlas", ShortUz: "Kiyim", Menu: "Ochish"}}
	l := Live{Texts: Texts{NameUz: "Atlas", ShortUz: "Kiyim", Menu: "Ochish"}, webhook: s.hookURL("77"), menu: s.AppURL(77)}
	if got := s.differs(b, l); len(got) != 0 {
		t.Fatal(got)
	}
	l.webhook, l.Menu, l.ShortRu = "https://other.example.org", "Menu", "Одежда"
	if got := s.differs(b, l); !slices.Equal(got, []string{"webhook", "menu", "short_ru"}) {
		t.Fatal(got)
	}
	if resendable(b, "photo") || resendable(b, "welcome_uz") || !resendable(b, "menu") || !resendable(b, "name_ru") {
		t.Fatal("resendable")
	}
	b.DefaultFields = []string{"photo"}
	if !resendable(b, "photo") {
		t.Fatal("the avatar cannot be sent again")
	}
}

func TestAvatar(t *testing.T) {
	for name, want := range map[string]string{"Atlas kiyim uyi": "AK", "«чорсу» savdo": "ЧS", "o‘zbek": "O", "🎁": "", "": ""} {
		if got := initials(name); got != want {
			t.Errorf("%q: %q", name, got)
		}
	}
	data, err := avatar("Чорсу Savdo")
	if err != nil {
		t.Fatal(err)
	}
	img, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil || img.Bounds().Dx() != photoSide {
		t.Fatal(err)
	}
	dark := 0
	for x := range photoSide {
		if r, _, _, _ := img.At(x, photoSide/2).RGBA(); r < 0x8000 {
			dark++
		}
	}
	if dark == 0 {
		t.Fatal("no letters")
	}
	if _, err := avatar(""); err != nil {
		t.Fatal(err)
	}
}
