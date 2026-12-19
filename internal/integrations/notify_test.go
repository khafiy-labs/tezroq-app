package integrations

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

type botTransport func(*http.Request) (*http.Response, error)

func (f botTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestTelegramMessage(t *testing.T) {
	for _, tc := range []struct {
		status   int
		reply    string
		accepted bool
	}{
		{200, `{"ok":true}`, true}, {403, `{"ok":false}`, false}, {200, `{"ok":false}`, false},
	} {
		transport := botTransport(func(r *http.Request) (*http.Response, error) {
			if r.Method != "POST" || r.URL.Path != "/botfixture/sendMessage" || r.FormValue("chat_id") != "42" || r.FormValue("text") != "Til & язык" {
				t.Fatal("unexpected message")
			}
			return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.reply))}, nil
		})
		if telegramMessage(t.Context(), "fixture", 42, "Til & язык", transport) != tc.accepted {
			t.Fatal(tc.status)
		}
	}
}
