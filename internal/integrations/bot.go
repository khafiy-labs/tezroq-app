package integrations

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"time"
)

// BotError says why a Bot API call failed. It never contains the address of
// the call, because the address contains the token.
type BotError struct {
	Kind BotFailure
	// RetryAfter is set only with BotLimited.
	RetryAfter time.Duration
}

type BotFailure string

const (
	BotUnauthorized BotFailure = "token refused"
	BotLimited      BotFailure = "too many requests"
	BotRejected     BotFailure = "request refused"
	BotUnavailable  BotFailure = "no answer"
	// BotBlocked means that the user blocked the bot or deleted the account.
	BotBlocked BotFailure = "blocked by the user"
)

func (e *BotError) Error() string { return "telegram bot: " + string(e.Kind) }

// Bot calls the Telegram Bot API for one token.
type Bot struct {
	Token     string
	Transport http.RoundTripper
}

type BotInfo struct {
	ID         int64  `json:"id"`
	IsBot      bool   `json:"is_bot"`
	Username   string `json:"username"`
	HasMainApp bool   `json:"has_main_web_app"`
}

func (b Bot) Me(ctx context.Context) (BotInfo, error) {
	var out BotInfo
	err := b.call(ctx, "getMe", nil, &out)
	return out, err
}

// Text reads a name, a short description or a description. An empty language
// reads the text for all other languages.
func (b Bot) Text(ctx context.Context, kind BotText, language string) (string, error) {
	out := map[string]string{}
	err := b.call(ctx, "getMy"+kind.method, map[string]any{"language_code": language}, &out)
	return out[kind.field], err
}

// SetText replaces one text. An empty value removes it.
func (b Bot) SetText(ctx context.Context, kind BotText, language, value string) error {
	return b.call(ctx, "setMy"+kind.method, map[string]any{kind.field: value, "language_code": language}, nil)
}

type BotText struct{ method, field string }

var (
	BotName        = BotText{"Name", "name"}
	BotShort       = BotText{"ShortDescription", "short_description"}
	BotDescription = BotText{"Description", "description"}
)

// SetMenu makes the menu button of every chat open url. An empty url restores
// the default button.
func (b Bot) SetMenu(ctx context.Context, text, url string) error {
	button := map[string]any{"type": "default"}
	if url != "" {
		button = map[string]any{"type": "web_app", "text": text, "web_app": map[string]string{"url": url}}
	}
	return b.call(ctx, "setChatMenuButton", map[string]any{"menu_button": button}, nil)
}

func (b Bot) SetWebhook(ctx context.Context, url, secret string, drop bool) error {
	return b.call(ctx, "setWebhook", map[string]any{"url": url, "secret_token": secret, "allowed_updates": []string{"message", "callback_query", "my_chat_member"}, "drop_pending_updates": drop}, nil)
}

func (b Bot) DeleteWebhook(ctx context.Context) error {
	return b.call(ctx, "deleteWebhook", nil, nil)
}

// Typing shows the typing status in a private chat. It is the only call that
// tests a chat without a message.
func (b Bot) Typing(ctx context.Context, chat int64) error {
	return b.call(ctx, "sendChatAction", map[string]any{"chat_id": chat, "action": "typing"}, nil)
}

// SetPhoto accepts only JPEG data.
func (b Bot) SetPhoto(ctx context.Context, jpeg []byte) error {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	err := form.WriteField("photo", `{"type":"static","photo":"attach://file"}`)
	if err == nil {
		var part io.Writer
		if part, err = form.CreateFormFile("file", "photo.jpg"); err == nil {
			_, err = part.Write(jpeg)
		}
	}
	if err == nil {
		err = form.Close()
	}
	if err != nil {
		return &BotError{Kind: BotRejected}
	}
	return b.send(ctx, "setMyProfilePhoto", form.FormDataContentType(), &body, nil)
}

func (b Bot) call(ctx context.Context, method string, params map[string]any, out any) error {
	if params == nil {
		params = map[string]any{}
	}
	body, err := json.Marshal(params)
	if err != nil {
		return &BotError{Kind: BotRejected}
	}
	return b.send(ctx, method, "application/json", bytes.NewReader(body), out)
}

func (b Bot) send(ctx context.Context, method, content string, body io.Reader, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.telegram.org/bot"+b.Token+"/"+method, body)
	if err != nil {
		return &BotError{Kind: BotUnauthorized}
	}
	req.Header.Set("Content-Type", content)
	client := http.Client{Transport: b.Transport, Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return &BotError{Kind: BotUnavailable}
	}
	defer res.Body.Close()
	var reply struct {
		OK         bool            `json:"ok"`
		Result     json.RawMessage `json:"result"`
		Parameters struct {
			RetryAfter int64 `json:"retry_after"`
		} `json:"parameters"`
	}
	decoded := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&reply)
	switch {
	// Telegram answers 404 for a token with a wrong format.
	case res.StatusCode == 401 || res.StatusCode == 404:
		return &BotError{Kind: BotUnauthorized}
	case res.StatusCode == 403:
		return &BotError{Kind: BotBlocked}
	case res.StatusCode == 429:
		return &BotError{Kind: BotLimited, RetryAfter: time.Duration(max(1, reply.Parameters.RetryAfter)) * time.Second}
	case res.StatusCode >= 500 || decoded != nil:
		return &BotError{Kind: BotUnavailable}
	case res.StatusCode != 200 || !reply.OK:
		return &BotError{Kind: BotRejected}
	}
	if out != nil && json.Unmarshal(reply.Result, out) != nil {
		return &BotError{Kind: BotUnavailable}
	}
	return nil
}
