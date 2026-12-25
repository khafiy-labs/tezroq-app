package integrations

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"net"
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

// A dial failure proves that nothing was sent. No other failure does.
func TestBotUnsent(t *testing.T) {
	for _, tc := range []struct {
		err    error
		unsent bool
	}{
		{&net.OpError{Op: "dial", Err: errors.New("refused")}, true},
		{&net.OpError{Op: "read", Err: errors.New("reset")}, false},
		{context.DeadlineExceeded, false},
	} {
		b := Bot{Token: "42:x", Transport: botTransport(func(*http.Request) (*http.Response, error) { return nil, tc.err })}
		_, err := b.SendText(t.Context(), 1, "x", 0)
		var e *BotError
		if !errors.As(err, &e) || e.Kind != BotUnavailable || e.Unsent != tc.unsent {
			t.Errorf("%v: %+v", tc.err, err)
		}
	}
}

func TestBotFile(t *testing.T) {
	for _, tc := range []struct {
		info string
		size int
		kind BotFailure
	}{
		{`{"file_path":"photos/file_1.jpg"}`, 5, ""},
		{`{"file_path":"photos/file_1.jpg","file_size":99999999}`, 5, BotRejected},
		{`{"file_path":"photos/file_1.jpg"}`, MaxFile + 1, BotRejected},
		{`{"file_path":"../../bot42:secret/getMe"}`, 5, BotRejected},
		{`{"file_path":"a?b"}`, 5, BotRejected},
		{`{}`, 5, BotRejected},
	} {
		b := Bot{Token: "42:secret", Transport: botTransport(func(r *http.Request) (*http.Response, error) {
			body := `{"ok":true,"result":` + tc.info + `}`
			if r.URL.Path == "/file/bot42:secret/photos/file_1.jpg" {
				body = strings.Repeat("x", tc.size)
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
		})}
		data, err := b.File(t.Context(), "id")
		var e *BotError
		if tc.kind == "" && (err != nil || len(data) != tc.size) || tc.kind != "" && (!errors.As(err, &e) || e.Kind != tc.kind) {
			t.Errorf("%s: %d bytes, %v", tc.info, len(data), err)
		}
	}
}

func TestBotProfileThumbnail(t *testing.T) {
	var valid bytes.Buffer
	if err := jpeg.Encode(&valid, image.NewRGBA(image.Rect(0, 0, 64, 64)), nil); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, info     string
		data           []byte
		good, download bool
	}{
		{"valid", `{"file_path":"photos/p.jpg"}`, valid.Bytes(), true, true},
		{"too-large-metadata", `{"file_path":"photos/p.jpg","file_size":300000}`, nil, false, false},
		{"too-large-body", `{"file_path":"photos/p.jpg"}`, bytes.Repeat([]byte("x"), 262145), false, true},
		{"not-jpeg", `{"file_path":"photos/p.jpg"}`, []byte("<svg/>"), false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			downloaded := false
			b := Bot{Token: "42:secret", Transport: botTransport(func(r *http.Request) (*http.Response, error) {
				body := []byte(`{"ok":true,"result":` + tc.info + `}`)
				if r.URL.Path == "/bot42:secret/getUserProfilePhotos" {
					body = []byte(`{"ok":true,"result":{"total_count":1,"photos":[[{"file_id":"large","width":640,"height":640},{"file_id":"small","file_unique_id":"stable","width":64,"height":64}]]}}`)
				}
				if r.URL.Path == "/file/bot42:secret/photos/p.jpg" {
					downloaded = true
					body = tc.data
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(body))}, nil
			})}
			p, err := b.ProfilePhoto(t.Context(), 42)
			if err != nil || !p.Has || p.FileID != "small" || p.UniqueID != "stable" {
				t.Fatalf("bad photo: %+v %v", p, err)
			}
			raw, err := b.Thumbnail(t.Context(), p.FileID)
			if (err == nil) != tc.good || downloaded != tc.download || (tc.good && !bytes.Equal(raw, valid.Bytes())) || (err != nil && strings.Contains(err.Error(), "secret")) {
				t.Fatalf("bad thumbnail: %d %v %v", len(raw), err, downloaded)
			}
		})
	}
}
