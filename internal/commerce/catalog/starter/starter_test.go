package starter_test

import (
	"regexp"
	"strings"
	"testing"

	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog/starter"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
)

// The same rule as the CHECK of migration 120.
var key = regexp.MustCompile(`^[a-z]+\.[a-z_]+$`)

func TestLists(t *testing.T) {
	seen := map[string]bool{}
	for _, business := range []string{"clothing", "confectionery", "cosmetics", "flowers", "furniture", "other"} {
		if invalid := (organization.Answers{Industry: business}).Invalid(); len(invalid) > 0 {
			t.Errorf("%s is not a business type", business)
		}
		list := starter.For(business)
		if len(list) == 0 {
			t.Errorf("%s has no categories", business)
		}
		for _, c := range list {
			if !key.MatchString(c.Key) || !strings.HasPrefix(c.Key, business+".") || seen[c.Key] {
				t.Errorf("%s has a wrong or repeated key %s", business, c.Key)
			}
			seen[c.Key] = true
			if c.Uz == "" || c.Ru == "" || strings.ContainsAny(c.Uz, "'`’") {
				t.Errorf("%s has the names %q and %q", c.Key, c.Uz, c.Ru)
			}
		}
	}
	if starter.For("") != nil || starter.For("bank") != nil {
		t.Error("an unknown type has categories")
	}
}

func TestKnownLocale(t *testing.T) {
	for locale, want := range map[string]bool{"": true, "uz-Latn": true, "ru": true, "uz": false, "en": false} {
		if starter.KnownLocale(locale) != want {
			t.Errorf("locale %q", locale)
		}
	}
}
