package bot

import (
	"bytes"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

const testToken = "77:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

func TestSeal(t *testing.T) {
	key := NewKey()
	box, err := seal(key, "org", "shop", 77, testToken)
	if err != nil || bytes.Contains(box, []byte(testToken)) {
		t.Fatal("token is readable", err)
	}
	if again, _ := seal(key, "org", "shop", 77, testToken); bytes.Equal(box, again) {
		t.Fatal("repeated nonce")
	}
	if got, err := open(key, "org", "shop", 77, box); err != nil || got != testToken {
		t.Fatal(got, err)
	}
	broken := slices.Clone(box)
	broken[len(broken)-1] ^= 1
	for name, try := range map[string]func() (string, error){
		"other key":   func() (string, error) { return open(NewKey(), "org", "shop", 77, box) },
		"other store": func() (string, error) { return open(key, "org", "other", 77, box) },
		"other bot":   func() (string, error) { return open(key, "org", "shop", 78, box) },
		"changed":     func() (string, error) { return open(key, "org", "shop", 77, broken) },
		"empty":       func() (string, error) { return open(key, "org", "shop", 77, nil) },
	} {
		if got, err := try(); !errors.Is(err, errSealed) || got != "" {
			t.Errorf("%s: %v", name, err)
		}
	}
	if webhookSecret(key, "org", "shop", 77) == webhookSecret(key, "org", "other", 77) || len(webhookSecret(key, "org", "shop", 77)) != 64 {
		t.Fatal("webhook secret")
	}
}

type transport func(*http.Request) (int, string)

func (f transport) RoundTrip(r *http.Request) (*http.Response, error) {
	status, body := f(r)
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func method(r *http.Request) string { return r.URL.Path[strings.LastIndexByte(r.URL.Path, '/')+1:] }

func TestInspect(t *testing.T) {
	s := Service{Key: NewKey(), Origin: "https://app.example.org", Shared: 5, Transport: transport(func(r *http.Request) (int, string) {
		var in map[string]string
		_ = json.NewDecoder(r.Body).Decode(&in)
		switch method(r) + in["language_code"] {
		case "getMe":
			return 200, `{"ok":true,"result":{"id":77,"is_bot":true,"username":"atlas_bot","has_main_web_app":true}}`
		case "getMyName", "getMyNameru":
			return 200, `{"ok":true,"result":{"name":"Atlas"}}`
		case "getMyShortDescriptionru":
			return 200, `{"ok":true,"result":{"short_description":"Одежда"}}`
		}
		return 200, `{"ok":true,"result":{}}`
	})}
	f, err := s.Inspect(t.Context(), testToken)
	if err != nil || f.info.ID != 77 || !f.info.HasMainApp || f.live != (Live{Texts: Texts{NameUz: "Atlas", ShortRu: "Одежда"}}) || !f.live.used() {
		t.Fatalf("%+v %v", f, err)
	}
	s.Shared = 77
	if _, err := s.Inspect(t.Context(), testToken); err != (Taken{}) {
		t.Fatal(err)
	}
	for _, token := range []string{"", "77", "77:short", testToken + "/x", " " + testToken} {
		if _, err := s.Inspect(t.Context(), token); err != errToken {
			t.Errorf("%q: %v", token, err)
		}
	}
	s.Key = nil
	if _, err := s.Inspect(t.Context(), testToken); err != ErrDisabled {
		t.Fatal(err)
	}
}

func TestDeliver(t *testing.T) {
	key := NewKey()
	sealed, err := seal(key, "org", "shop", 77, testToken)
	if err != nil {
		t.Fatal(err)
	}
	answers := map[string]int{}
	var calls []string
	hook, drop := "", true
	s := Service{Key: key, Origin: "https://app.example.org", Transport: transport(func(r *http.Request) (int, string) {
		calls = append(calls, method(r))
		body, _ := io.ReadAll(r.Body)
		if method(r) == "setWebhook" && (!strings.Contains(string(body), `"url":"https://app.example.org/api/v1/webhooks/telegram/77"`) || !strings.Contains(string(body), webhookSecret(key, "org", "shop", 77)) || !strings.Contains(string(body), `"drop_pending_updates":`+strconv.FormatBool(drop))) {
			t.Error("webhook", string(body))
		}
		if method(r) == "setChatMenuButton" && !strings.Contains(string(body), `"url":"https://app.example.org/?bot=77"`) {
			t.Error("menu", string(body))
		}
		if status := answers[method(r)]; status != 0 {
			return status, `{"ok":false,"parameters":{"retry_after":9}}`
		}
		return 200, `{"ok":true,"result":{"username":"new_name","url":"` + hook + `"}}`
	})}
	b := func() *Bot {
		return &Bot{ID: "77", number: 77, org: "org", shop: "shop", sealed: sealed, Texts: Texts{Photo: "m"}, Pending: []string{"webhook", "menu", "name_uz", "photo"}}
	}
	got := b()
	sent, code, retry := s.deliver(t.Context(), got, true)
	if !slices.Equal(sent, []string{"webhook", "menu", "name_uz"}) || code != codeRejected || retry != nil || got.Username != "new_name" {
		t.Fatal(sent, code, retry, got.Username)
	}
	answers["setMyName"] = 429
	if sent, code, retry = s.deliver(t.Context(), b(), true); len(sent) != 2 || code != codeLimited || retry == nil || *retry != 9 {
		t.Fatal(sent, code, retry)
	}
	answers["setWebhook"] = 502
	calls = nil
	if sent, code, _ = s.deliver(t.Context(), b(), true); len(sent) != 0 || code != codeUnavailable || len(calls) != 2 {
		t.Fatal(sent, code, calls)
	}
	answers["getMe"] = 401
	if sent, code, _ = s.deliver(t.Context(), b(), true); len(sent) != 0 || code != codeRevoked {
		t.Fatal(sent, code)
	}
	delete(answers, "getMe")
	delete(answers, "setWebhook")
	foreign := b()
	foreign.SyncedAt, foreign.Pending, hook = new(time.Time), []string{"webhook", "menu"}, "https://old.example.org/secret"
	calls = nil
	if sent, code, _ = s.deliver(t.Context(), foreign, false); !slices.Equal(sent, []string{"menu"}) || code != codeForeign || slices.Contains(calls, "setWebhook") {
		t.Fatal(sent, code, calls)
	}
	drop = false
	if sent, code, _ = s.deliver(t.Context(), foreign, true); len(sent) != 2 || code != "" {
		t.Fatal(sent, code)
	}
	s.Key = NewKey()
	if _, code, _ = s.deliver(t.Context(), b(), true); code != codeRevoked {
		t.Fatal(code)
	}
}

func TestSquare(t *testing.T) {
	src := image.NewNRGBA(image.Rect(0, 0, 300, 100))
	src.Set(150, 50, color.NRGBA{A: 255})
	var in bytes.Buffer
	if err := png.Encode(&in, src); err != nil {
		t.Fatal(err)
	}
	out, err := square(in.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	got, err := jpeg.Decode(bytes.NewReader(out))
	if err != nil || got.Bounds().Dx() != photoSide || got.Bounds().Dy() != photoSide {
		t.Fatal(err)
	}
	if r, _, _, _ := got.At(1, 1).RGBA(); r < 0xf000 {
		t.Fatal("transparent areas must be white")
	}
	if _, err := square([]byte("text")); err == nil {
		t.Fatal("accepted text")
	}
}

func TestAppURL(t *testing.T) {
	s := Service{Origin: "https://app.example.org", AppPath: "/app/"}
	if u := s.AppURL(77); u != "https://app.example.org/app/?bot=77" {
		t.Fatal(u)
	}
	s.AppPath = "/"
	if u := s.AppURL(77); u != "https://app.example.org/?bot=77" {
		t.Fatal(u)
	}
}
