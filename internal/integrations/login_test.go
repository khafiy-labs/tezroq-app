package integrations

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"fmt"
	"io"
	"mime"
	"mime/quotedprintable"
	"net/mail"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

func TestTelegram(t *testing.T) {
	key := hmac.New(sha256.New, []byte("WebAppData"))
	key.Write([]byte("fixture"))
	mac := hmac.New(sha256.New, key.Sum(nil))
	mac.Write([]byte("auth_date=1000\nuser={\"id\":42}"))
	raw := fmt.Sprintf("user={\"id\":42}&auth_date=1000&hash=%x", mac.Sum(nil))
	for _, c := range []struct {
		data string
		now  int64
		want string
	}{{raw, 1299, "42"}, {raw, 1300, ""}, {raw, 999, ""}, {strings.Replace(raw, "42", "43", 1), 1001, ""}, {raw + "&user=x", 1001, ""}} {
		if a, _ := Telegram("fixture", c.data, time.Unix(c.now, 0)); a.ID != c.want {
			t.Error("unexpected Telegram identity")
		}
	}
}

// The names come only from the signed data and never stop the login.
func TestTelegramNames(t *testing.T) {
	for user, want := range map[string]login.Account{
		`{"id":42,"first_name":" Ali ","last_name":"Valiyev","username":"ali_v"}`: {ID: "42", Name: "Ali Valiyev", Username: "ali_v"},
		`{"id":42,"first_name":"Ali"}`:                                            {ID: "42", Name: "Ali"},
		`{"id":42,"username":"bad name/../x"}`:                                    {ID: "42"},
		`{"id":42,"first_name":"A\n\u202el\u0000i"}`:                              {ID: "42", Name: "A li"},
		`{"id":42,"first_name":"` + strings.Repeat("ў", 200) + `"}`:               {ID: "42", Name: strings.Repeat("ў", 130)},
	} {
		key := hmac.New(sha256.New, []byte("WebAppData"))
		key.Write([]byte("fixture"))
		mac := hmac.New(sha256.New, key.Sum(nil))
		mac.Write([]byte("auth_date=1000\nuser=" + user))
		raw := url.Values{"auth_date": {"1000"}, "user": {user}, "hash": {fmt.Sprintf("%x", mac.Sum(nil))}}
		if got, _ := Telegram("fixture", raw.Encode(), time.Unix(1001, 0)); got != want {
			t.Errorf("%.60s: %+v", user, got)
		}
	}
}

func TestMail(t *testing.T) {
	d := t.TempDir()
	if Local(d)("a@example.org", "subject", "fixture") != nil {
		t.Fatal("write")
	}
	files, _ := os.ReadDir(d)
	if len(files) != 1 || Address("a@example.org\r\nBcc: other@example.org") || SMTP("", "", "", "")("a@example.org", "subject", "fixture") == nil {
		t.Fatal("mail adapters")
	}
	link := "https://example.org/admin/invite#" + strings.Repeat("a", 43)
	data, err := message("shop@example.org", "a@example.org", InviteSubject, InviteText(link), time.Unix(0, 0))
	if err != nil {
		t.Fatal(err)
	}
	m, err := mail.ReadMessage(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	subject, _ := new(mime.WordDecoder).DecodeHeader(m.Header.Get("Subject"))
	body, _ := io.ReadAll(quotedprintable.NewReader(m.Body))
	if _, err := m.Header.Date(); err != nil || m.Header.Get("Message-ID") == "" || subject != InviteSubject || !strings.Contains(string(body), link) {
		t.Fatal("mail message")
	}
}
