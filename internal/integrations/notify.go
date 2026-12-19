package integrations

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// TelegramMessage reports confirmed acceptance only. Never return a token-bearing URL error.
func TelegramMessage(ctx context.Context, token string, chat int64, body string) bool {
	return telegramMessage(ctx, token, chat, body, nil)
}

func telegramMessage(ctx context.Context, token string, chat int64, body string, transport http.RoundTripper) bool {
	if chat <= 0 || token == "" {
		return false
	}
	form := url.Values{"chat_id": {strconv.FormatInt(chat, 10)}, "text": {body}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.telegram.org/bot"+token+"/sendMessage", strings.NewReader(form.Encode()))
	if err != nil {
		return false
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	client := http.Client{Transport: transport, Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	var result struct {
		OK bool `json:"ok"`
	}
	return res.StatusCode == 200 && json.NewDecoder(res.Body).Decode(&result) == nil && result.OK
}
