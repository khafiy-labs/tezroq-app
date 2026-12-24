package integrations

import (
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestBotFailures(t *testing.T) {
	const token = "42:secret-part"
	for _, tc := range []struct {
		status int
		body   string
		kind   BotFailure
		retry  time.Duration
	}{
		{401, `{"ok":false}`, BotUnauthorized, 0},
		{404, `{"ok":false}`, BotUnauthorized, 0},
		{400, `{"ok":false}`, BotRejected, 0},
		{200, `{"ok":false}`, BotRejected, 0},
		{429, `{"ok":false,"parameters":{"retry_after":7}}`, BotLimited, 7 * time.Second},
		{403, `{"ok":false}`, BotBlocked, 0},
		{502, `<html>`, BotUnavailable, 0},
		{200, `<html>`, BotUnavailable, 0},
	} {
		b := Bot{Token: token, Transport: botTransport(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
		})}
		_, err := b.Me(t.Context())
		var e *BotError
		if !errors.As(err, &e) || e.Kind != tc.kind || e.RetryAfter != tc.retry {
			t.Errorf("%d %s: %v", tc.status, tc.body, err)
		}
	}
	b := Bot{Token: token, Transport: botTransport(func(r *http.Request) (*http.Response, error) {
		return nil, errors.New("dial " + r.URL.String())
	})}
	if _, err := b.Me(t.Context()); err == nil || strings.Contains(err.Error(), "secret") {
		t.Fatal("the error contains the token")
	}
}

func TestBotPhoto(t *testing.T) {
	b := Bot{Token: "42:x", Transport: botTransport(func(r *http.Request) (*http.Response, error) {
		file, header, err := r.FormFile("file")
		if err != nil || header.Filename != "photo.jpg" || r.FormValue("photo") != `{"type":"static","photo":"attach://file"}` || r.URL.Path != "/bot42:x/setMyProfilePhoto" {
			t.Error("unexpected upload")
			return nil, io.EOF
		}
		if data, _ := io.ReadAll(file); string(data) != "jpeg" {
			t.Error("unexpected data")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"ok":true,"result":true}`))}, nil
	})}
	if err := b.SetPhoto(t.Context(), []byte("jpeg")); err != nil {
		t.Fatal(err)
	}
}
