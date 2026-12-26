package integrations

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

type page struct {
	status int
	body   string
}

func (p page) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.String() != "https://t.me/atlas_bot" {
		return nil, http.ErrNotSupported
	}
	return &http.Response{StatusCode: p.status, Body: io.NopCloser(strings.NewReader(p.body))}, nil
}

func TestCheckUsername(t *testing.T) {
	for _, c := range []struct {
		page page
		want UsernameStatus
	}{
		{page{200, `<div class="tgme_page_photo"></div><div class="tgme_page_title"><span>Atlas</span></div>`}, UsernameTaken},
		{page{200, `<div class="tgme_page_icon"></div><div class="tgme_page_description">`}, UsernameFree},
		{page{200, `<html></html>`}, UsernameUnknown},
		{page{302, ``}, UsernameUnknown},
		{page{429, `<div class="tgme_page_icon">`}, UsernameUnknown},
	} {
		if got := CheckUsername(t.Context(), c.page, "atlas_bot"); got != c.want {
			t.Errorf("%v: %s, want %s", c.page, got, c.want)
		}
	}
	if got := CheckUsername(t.Context(), page{}, "other_bot"); got != UsernameUnknown {
		t.Errorf("network failure: %s", got)
	}
}
