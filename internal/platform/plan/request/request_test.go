package request

import (
	"strings"
	"testing"
)

func TestNormalize(t *testing.T) {
	for _, c := range []struct{ kind, value, want string }{
		{"telegram", " shop_owner ", "@shop_owner"},
		{"telegram", "@shop_owner", "@shop_owner"},
		{"telegram", "@ab", ""},
		{"telegram", "https://t.me/shop", ""},
		{"phone", "90 123-45-67", "+998901234567"},
		{"phone", "998 (90) 1234567", "+998901234567"},
		{"phone", "+7 900 123 45 67", "+79001234567"},
		{"phone", "+998<b>", ""},
		{"email", "a@example.org", "a@example.org"},
		{"email", "A <a@example.org>", ""},
		{"email", "a@example.org\r\nBcc: b@example.org", ""},
		{"email", strings.Repeat("a", 250) + "@example.org", ""},
		{"fax", "123456789", ""},
	} {
		got, ok := normalize(c.kind, c.value)
		if ok != (c.want != "") || ok && got != c.want {
			t.Errorf("%s %q: %q %v", c.kind, c.value, got, ok)
		}
	}
}

func TestClean(t *testing.T) {
	if got := clean("  bir\r\nikki\x00\u202e<script>\x1b "); got != "bir\nikki<script>" {
		t.Errorf("%q", got)
	}
}

func TestCheck(t *testing.T) {
	good := func() application {
		a := application{Plan: "pro", Version: 1, Consent: true}
		a.Contact.Kind, a.Contact.Value = "phone", "901234567"
		return a
	}
	a := good()
	a.Note = strings.Repeat("ш", maxNote)
	if err := a.check(); err != nil || a.Contact.Value != "+998901234567" {
		t.Fatal(err, a.Contact)
	}
	for name, change := range map[string]func(*application){
		"free plan":    func(a *application) { a.Plan = "free" },
		"plan pattern": func(a *application) { a.Plan = "Pro'--" },
		"version":      func(a *application) { a.Version = 0 },
		"contact":      func(a *application) { a.Contact.Value = "" },
		"long note":    func(a *application) { a.Note = strings.Repeat("ш", maxNote+1) },
		"no consent":   func(a *application) { a.Consent = false },
	} {
		a := good()
		change(&a)
		if a.check() == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
