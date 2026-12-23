package startup

import (
	"strings"
	"testing"
)

func TestBotKey(t *testing.T) {
	for raw, size := range map[string]int{"": 0, strings.Repeat("A", 43) + "=": 32, "AAAA": -1, "not base64": -1} {
		t.Setenv("APP_ENV", "local")
		t.Setenv("DATABASE_URL", "postgres://localhost/test")
		t.Setenv("LOGIN_MAIL", "")
		t.Setenv("BOT_TOKEN_KEY", raw)
		c, err := Load()
		if size < 0 {
			if err == nil || strings.Contains(err.Error(), raw) {
				t.Errorf("%q: %v", raw, err)
			}
		} else if err != nil || len(c.BotKey) != size {
			t.Errorf("%q: %d bytes, %v", raw, len(c.BotKey), err)
		}
	}
}
