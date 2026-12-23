package webhook

import (
	"testing"

	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
)

func TestGreeting(t *testing.T) {
	for _, tc := range []struct {
		texts                  bot.Texts
		language, text, button string
	}{
		{bot.Texts{WelcomeUz: "Salom", WelcomeRu: "Привет"}, "ru", "Привет", "Открыть магазин"},
		{bot.Texts{WelcomeUz: "Salom"}, "ru-RU", "Salom", "Открыть магазин"},
		{bot.Texts{WelcomeUz: "Salom", WelcomeRu: "Привет"}, "en", "Salom", "Do‘konni ochish"},
		{bot.Texts{}, "", "Assalomu alaykum! Atlas do‘koniga xush kelibsiz.", "Do‘konni ochish"},
		{bot.Texts{}, "ru", "Здравствуйте! Добро пожаловать в магазин «Atlas».", "Открыть магазин"},
	} {
		if text, button := greeting(tc.texts, "Atlas", tc.language); text != tc.text || button != tc.button {
			t.Errorf("%+v: %q %q", tc, text, button)
		}
	}
	for text, want := range map[string]bool{"/start": true, "/start abc": true, "/start@atlas_bot": true, "/started": false, "start": false, "": false} {
		if start.MatchString(text) != want {
			t.Error(text)
		}
	}
}
