package webhook

import (
	"encoding/json"
	"net/http/httptest"
	"regexp"
	"testing"
	"unicode"
	"unicode/utf8"
)

func TestCallbackAnswerLanguage(t *testing.T) {
	for language, want := range map[string]string{"": unlinked[0], "uz": unlinked[0], "en": unlinked[0], "ru": unlinked[1], "ru-RU": unlinked[1]} {
		w := httptest.NewRecorder()
		answer(w, "cb1", language, unlinked)
		var got map[string]string
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got["text"] != want || got["callback_query_id"] != "cb1" || got["method"] != "answerCallbackQuery" {
			t.Errorf("%q: %v %v", language, got, err)
		}
	}
}

func TestCallbackAnswerTexts(t *testing.T) {
	texts := []bilingual{unlinked, suspended, unsupported}
	for _, text := range replies {
		texts = append(texts, text)
	}
	// Two sentences: what happened, and what the seller must do.
	sentences := regexp.MustCompile(`^[^.]+\. [^.]+\.$`)
	for _, text := range texts {
		for i, side := range text {
			if utf8.RuneCountInString(side) > 200 || !sentences.MatchString(side) || regexp.MustCompile(`[0-9_]`).MatchString(side) {
				t.Errorf("wrong text %q", side)
			}
			cyrillic := false
			for _, r := range side {
				cyrillic = cyrillic || unicode.Is(unicode.Cyrillic, r)
			}
			if cyrillic != (i == 1) {
				t.Errorf("wrong language %q", side)
			}
		}
	}
}
