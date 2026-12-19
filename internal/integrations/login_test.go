package integrations

import (
	"crypto/hmac"
	"crypto/sha256"
	"fmt"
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
	if Local(d)("a@example.org", "fixture") != nil {
		t.Fatal("write")
	}
	files, _ := os.ReadDir(d)
	if len(files) != 1 || Address("a@example.org\r\nBcc: other@example.org") || SMTP("", "", "", "")("a@example.org", "fixture") == nil {
		t.Fatal("mail adapters")
	}
}
