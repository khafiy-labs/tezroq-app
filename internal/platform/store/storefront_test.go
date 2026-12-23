package store

import (
	"strings"
	"testing"
)

func TestStorefrontFields(t *testing.T) {
	for _, c := range []struct {
		change func(*storefront)
		ok     bool
	}{
		{func(*storefront) {}, true},
		{func(v *storefront) { v.Description = strings.Repeat("ў", maxDescription) }, true},
		{func(v *storefront) { v.Description = strings.Repeat("ў", maxDescription+1) }, false},
		{func(v *storefront) { v.Description = "a\nb" }, false},
		{func(v *storefront) { v.Layout = "list" }, true},
		{func(v *storefront) { v.Layout = "table" }, false},
		{func(v *storefront) { v.LogoMedia = "60000000-0000-4000-8000-000000000001" }, true},
		{func(v *storefront) { v.LogoMedia = "../secret" }, false},
	} {
		v := storefront{Color: "#166a57"}
		c.change(&v)
		if _, err := (layers{Storefront: &v}).resolve(); (err == nil) != c.ok {
			t.Errorf("%+v: %v", v, err)
		}
	}
	v := storefront{Logo: "https://cdn.test/logo.png"}
	if got := v.logoURL(t.Context(), nil, "o", "s"); got != v.Logo {
		t.Error(got)
	}
	v.LogoMedia = "60000000-0000-4000-8000-000000000001"
	if got := v.logoURL(t.Context(), nil, "o", "s"); got != "" {
		t.Error(got)
	}
}
