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
	"os"
	"strings"
	"testing"
	"time"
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
		if id, _ := Telegram("fixture", c.data, time.Unix(c.now, 0)); id != c.want {
			t.Error("unexpected Telegram identity")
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
