package bot

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
)

func TestChange(t *testing.T) {
	text := func(s string) *string { return &s }
	version := int64(1)
	for field, c := range map[string]change{
		"expected_version": {},
		"name_uz":          {Expected: &version, NameUz: text("  ")},
		"name_ru":          {Expected: &version, NameRu: text(strings.Repeat("я", 65))},
		"short_uz":         {Expected: &version, ShortUz: text(strings.Repeat("a", 121))},
		"description_ru":   {Expected: &version, DescriptionRu: text(strings.Repeat("я", 513))},
		"welcome_uz":       {Expected: &version, WelcomeUz: text("a\x00b")},
		"menu_text":        {Expected: &version, Menu: text("a\nb")},
		"photo_media":      {Expected: &version, Photo: text("")},
	} {
		current := Texts{NameUz: "Atlas", Photo: "00000000-0000-4000-8000-000000000001"}
		_, err := c.apply(&current)
		var e *api.Error
		if !errors.As(err, &e) || e.Code != "INVALID_BOT" || e.Field != field {
			t.Errorf("%s: %v", field, err)
		}
	}
	// Telegram counts characters, not bytes.
	long := strings.Repeat("😀", 64)
	current := Texts{NameUz: "Atlas", ShortUz: "same", Menu: "Do‘kon"}
	items, err := change{Expected: &version, NameUz: &long, ShortUz: text(" same "), WelcomeUz: text("a\r\nb"), Menu: text("Ochish")}.apply(&current)
	if err != nil || !slices.Equal(items, []string{"name_uz", "menu"}) || current.WelcomeUz != "a\nb" || current.NameUz != long {
		t.Fatal(items, current, err)
	}
	for _, id := range []string{"", "0", "-1", "+1", "01", "1 ", "99999999999999999"} {
		if ParseID(id) != 0 {
			t.Errorf("accepted %q", id)
		}
	}
	if ParseID("7123456789") != 7123456789 {
		t.Fatal("bot ID")
	}
}
