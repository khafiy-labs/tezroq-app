package integrations

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image/jpeg"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"time"
)

// BotError says why a Bot API call failed. It never contains the address of
// the call, because the address contains the token.
type BotError struct {
	Kind BotFailure
	// RetryAfter is set only with BotLimited.
	RetryAfter time.Duration
	// Unsent is set only when Telegram certainly did not get the request.
	// Without it, a call that got no answer may still have worked.
	Unsent bool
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
	ID            int64  `json:"id"`
	IsBot         bool   `json:"is_bot"`
	Username      string `json:"username"`
	HasMainApp    bool   `json:"has_main_web_app"`
	CanManageBots bool   `json:"can_manage_bots"`
}

func (b Bot) Me(ctx context.Context) (BotInfo, error) {
	var out BotInfo
	err := b.call(ctx, "getMe", nil, &out)
	return out, err
}

// ManagedToken retrieves a token only for a bot managed by this bot.
func (b Bot) ManagedToken(ctx context.Context, id int64) (string, error) {
	var token string
	err := b.call(ctx, "getManagedBotToken", map[string]any{"user_id": id}, &token)
	return token, err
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

// Menu reads the default menu button. The url is empty for a button of Telegram.
func (b Bot) Menu(ctx context.Context) (text, url string, err error) {
	var out struct {
		Text string `json:"text"`
		App  struct {
			URL string `json:"url"`
		} `json:"web_app"`
	}
	err = b.call(ctx, "getChatMenuButton", nil, &out)
	return out.Text, out.App.URL, err
}

// Webhook returns an empty address for a bot without a webhook.
func (b Bot) Webhook(ctx context.Context) (string, error) {
	var out struct {
		URL string `json:"url"`
	}
	err := b.call(ctx, "getWebhookInfo", nil, &out)
	return out.URL, err
}

// HasPhoto reports whether the user or the bot with this ID has a photo. It
// also returns true with an error, because the photo is then unknown.
type ProfilePicture struct {
	Has              bool
	FileID, UniqueID string
}

func (b Bot) ProfilePhoto(ctx context.Context, id int64) (ProfilePicture, error) {
	var out struct {
		Total  int `json:"total_count"`
		Photos [][]struct {
			FileID   string `json:"file_id"`
			UniqueID string `json:"file_unique_id"`
			Width    int    `json:"width"`
			Height   int    `json:"height"`
			Size     int64  `json:"file_size"`
		} `json:"photos"`
	}
	err := b.call(ctx, "getUserProfilePhotos", map[string]any{"user_id": id, "limit": 1}, &out)
	result := ProfilePicture{Has: err != nil || out.Total > 0}
	if err == nil && len(out.Photos) > 0 {
		for _, p := range out.Photos[0] {
			if p.Width > 0 && p.Height > 0 && p.Width <= 512 && p.Height <= 512 && p.Size <= 256<<10 && p.FileID != "" {
				result.FileID, result.UniqueID = p.FileID, p.UniqueID
				break
			}
		}
	}
	return result, err
}
func (b Bot) HasPhoto(ctx context.Context, id int64) (bool, error) {
	p, err := b.ProfilePhoto(ctx, id)
	return p.Has, err
}
func (b Bot) Thumbnail(ctx context.Context, id string) ([]byte, error) {
	raw, err := b.file(ctx, id, 256<<10)
	if err != nil {
		return nil, err
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(raw))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 512 || cfg.Height > 512 {
		return nil, &BotError{Kind: BotRejected}
	}
	return raw, nil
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
	return b.send(ctx, callTime, "setMyProfilePhoto", form.FormDataContentType(), &body, nil)
}

func (b Bot) call(ctx context.Context, method string, params map[string]any, out any) error {
	if params == nil {
		params = map[string]any{}
	}
	body, err := json.Marshal(params)
	if err != nil {
		return &BotError{Kind: BotRejected}
	}
	return b.send(ctx, callTime, method, "application/json", bytes.NewReader(body), out)
}

const (
	callTime = 5 * time.Second
	fileTime = 25 * time.Second
	// MaxFile is the limit of Telegram for a photo that a bot sends. A bot
	// can download 20 MB, but the media flow stores at most 10 MB.
	MaxFile = 10 << 20
)

type sentMessage struct {
	ID int64 `json:"message_id"`
}

func quote(message int64) map[string]any {
	return map[string]any{"message_id": message, "allow_sending_without_reply": true}
}

// SendText sends plain text without a parse mode, so no character of it is
// markup. It returns the ID of the message. reply is zero or a message ID.
func (b Bot) SendText(ctx context.Context, chat int64, text string, reply int64) (int64, error) {
	params := map[string]any{"chat_id": chat, "text": text}
	if reply != 0 {
		params["reply_parameters"] = quote(reply)
	}
	var out sentMessage
	err := b.call(ctx, "sendMessage", params, &out)
	return out.ID, err
}

// SendPhoto uploads the photo, so Telegram never gets an address of our storage.
func (b Bot) SendPhoto(ctx context.Context, chat int64, photo []byte, caption string, reply int64) (int64, error) {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	fields := map[string]string{"chat_id": strconv.FormatInt(chat, 10), "caption": caption}
	if reply != 0 {
		raw, _ := json.Marshal(quote(reply))
		fields["reply_parameters"] = string(raw)
	}
	for name, value := range fields {
		if value != "" {
			_ = form.WriteField(name, value) // A buffer never fails.
		}
	}
	part, err := form.CreateFormFile("photo", "photo")
	if err == nil {
		_, _ = part.Write(photo)
		err = form.Close()
	}
	if err != nil {
		return 0, &BotError{Kind: BotRejected}
	}
	var out sentMessage
	err = b.send(ctx, fileTime, "sendPhoto", form.FormDataContentType(), &body, &out)
	return out.ID, err
}

var filePath = regexp.MustCompile(`^[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*$`)

// File downloads a file that a user sent. It refuses a file above MaxFile.
func (b Bot) File(ctx context.Context, id string) ([]byte, error) { return b.file(ctx, id, MaxFile) }
func (b Bot) file(ctx context.Context, id string, limit int64) ([]byte, error) {
	var info struct {
		Path string `json:"file_path"`
		Size int64  `json:"file_size"`
	}
	if err := b.call(ctx, "getFile", map[string]any{"file_id": id}, &info); err != nil {
		return nil, err
	}
	if info.Size > limit || !filePath.MatchString(info.Path) {
		return nil, &BotError{Kind: BotRejected}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.telegram.org/file/bot"+b.Token+"/"+info.Path, nil)
	if err != nil {
		return nil, &BotError{Kind: BotRejected}
	}
	res, err := b.http(fileTime).Do(req)
	if err != nil {
		// The error holds the address, and the address holds the token.
		return nil, &BotError{Kind: BotUnavailable}
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		// The path of a file can expire, so the caller may ask for it again.
		return nil, &BotError{Kind: BotUnavailable}
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return nil, &BotError{Kind: BotUnavailable}
	}
	if int64(len(data)) > limit {
		return nil, &BotError{Kind: BotRejected}
	}
	return data, nil
}

func (b Bot) http(limit time.Duration) *http.Client {
	return &http.Client{Transport: b.Transport, Timeout: limit, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func (b Bot) send(ctx context.Context, limit time.Duration, method, content string, body io.Reader, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.telegram.org/bot"+b.Token+"/"+method, body)
	if err != nil {
		return &BotError{Kind: BotUnauthorized}
	}
	req.Header.Set("Content-Type", content)
	res, err := b.http(limit).Do(req)
	if err != nil {
		var op *net.OpError
		return &BotError{Kind: BotUnavailable, Unsent: errors.As(err, &op) && op.Op == "dial"}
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
