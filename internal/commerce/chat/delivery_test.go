package chat

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Only a failure that certainly sent nothing may repeat by itself.
func TestResult(t *testing.T) {
	fail := func(kind integrations.BotFailure, unsent bool, wait time.Duration) error {
		return &integrations.BotError{Kind: kind, Unsent: unsent, RetryAfter: wait}
	}
	for name, tc := range map[string]struct {
		err          error
		attempt      int
		status, code string
		wait         time.Duration
	}{
		"accepted":      {nil, 1, statusSent, "", 0},
		"timeout":       {fail(integrations.BotUnavailable, false, 0), 1, statusUncertain, codeUncertain, 0},
		"unknown":       {errors.New("x"), 1, statusUncertain, codeUncertain, 0},
		"no connection": {fail(integrations.BotUnavailable, true, 0), 2, statusRetry, "BOT_UNAVAILABLE", 10 * time.Second},
		"last try":      {fail(integrations.BotUnavailable, true, 0), maxAttempts, statusFailed, "BOT_UNAVAILABLE", 0},
		"limit":         {fail(integrations.BotLimited, false, time.Hour), 1, statusRetry, "BOT_RATE_LIMITED", time.Hour},
		"limit at last": {fail(integrations.BotLimited, false, time.Hour), maxAttempts, statusFailed, "BOT_RATE_LIMITED", 0},
		"blocked":       {fail(integrations.BotBlocked, false, 0), 1, statusFailed, "BOT_BLOCKED", 0},
		"revoked token": {fail(integrations.BotUnauthorized, false, 0), 1, statusFailed, codeRevoked, 0},
		"wrong request": {fail(integrations.BotRejected, false, 0), 1, statusFailed, "BOT_REJECTED", 0},
	} {
		got := result(tc.err, tc.attempt)
		if got.status != tc.status || got.code != tc.code || got.wait != tc.wait || got.blocked != (name == "blocked") {
			t.Errorf("%s: %+v", name, got)
		}
	}
	if backoff(1) != 5*time.Second || backoff(100) != 10*time.Minute {
		t.Error("wrong backoff")
	}
}

func TestDraft(t *testing.T) {
	// An emoji has two UTF-16 units, and Telegram counts units.
	for _, tc := range []struct {
		d  draft
		ok bool
	}{
		{draft{Text: strings.Repeat("😀", 2048)}, true},
		{draft{Text: strings.Repeat("😀", 2049)}, false},
		{draft{Text: strings.Repeat("a", 1024), Photo: "p"}, true},
		{draft{Text: strings.Repeat("a", 1025), Photo: "p"}, false},
		{draft{Photo: "p"}, true},
		{draft{Text: " \x00\n"}, false},
	} {
		if err := tc.d.check(); (err == nil) != tc.ok {
			t.Errorf("%d characters, photo %q: %v", len(tc.d.Text), tc.d.Photo, err)
		}
	}
	if got := clean(" a\x00b\r\nc\u009f<b> "); got != "ab\nc<b>" {
		t.Errorf("%q", got)
	}
}

func TestFits(t *testing.T) {
	for _, tc := range []struct {
		image store.Image
		ok    bool
	}{
		{store.Image{Mime: "image/jpeg", Width: 4000, Height: 3000}, true},
		{store.Image{Mime: "image/webp", Width: 40, Height: 30}, false},
		{store.Image{Mime: "image/png", Width: 8000, Height: 2001}, false},
		{store.Image{Mime: "image/png", Width: 2100, Height: 100}, false},
	} {
		if fits(tc.image) != tc.ok {
			t.Errorf("%+v", tc.image)
		}
	}
}

// The connection budget of the API has no place for a loop without work.
func TestLoops(t *testing.T) {
	if n := len((&Service{}).Loops()); n != 0 {
		t.Errorf("%d loops without chats and storage", n)
	}
	if n := len((&Service{On: true}).Loops()); n != senders {
		t.Errorf("%d loops without storage", n)
	}
	if n := len((&Service{On: true, Keep: 365}).Loops()); n != senders+1 {
		t.Errorf("%d loops with explicit retention", n)
	}
	if more, err := (&Service{Keep: 365}).Clean(t.Context()); more || err != nil {
		t.Errorf("disabled chat cleanup: %v %v", more, err)
	}
}
