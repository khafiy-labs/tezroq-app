package integrations

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/url"
	"time"
)

// UsernameStatus says what the public page of a Telegram username shows.
type UsernameStatus string

const (
	UsernameFree    UsernameStatus = "available"
	UsernameTaken   UsernameStatus = "taken"
	UsernameUnknown UsernameStatus = "unknown"
)

// CheckUsername reads https://t.me/{name}, because the Bot API has no method
// for it. Only a used name has a title there. A page that has no known sign
// gives UsernameUnknown. The caller must validate the name.
func CheckUsername(ctx context.Context, transport http.RoundTripper, name string) UsernameStatus {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://t.me/"+url.PathEscape(name), nil)
	if err != nil {
		return UsernameUnknown
	}
	res, err := Bot{Transport: transport}.http(5 * time.Second).Do(req)
	if err != nil {
		return UsernameUnknown
	}
	defer res.Body.Close()
	page, err := io.ReadAll(io.LimitReader(res.Body, 256<<10))
	switch {
	case err != nil || res.StatusCode != http.StatusOK:
		return UsernameUnknown
	case bytes.Contains(page, []byte(`class="tgme_page_title"`)):
		return UsernameTaken
	case bytes.Contains(page, []byte(`class="tgme_page_icon"`)):
		return UsernameFree
	}
	return UsernameUnknown
}
