package integrations

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Telegram returns only the signed buyer ID and a canonical replay key.
func Telegram(token, raw string, now time.Time) (string, []byte) {
	v, err := url.ParseQuery(raw)
	if token == "" || err != nil {
		return "", nil
	}
	sig, err := hex.DecodeString(v.Get("hash"))
	if err != nil || len(v["hash"]) != 1 {
		return "", nil
	}
	v.Del("hash")
	var lines []string
	for k, values := range v {
		if len(values) != 1 || strings.ContainsAny(k, "=\r\n") || strings.ContainsAny(values[0], "\r\n") {
			return "", nil
		}
		lines = append(lines, k+"="+values[0])
	}
	sort.Strings(lines)
	key := hmac.New(sha256.New, []byte("WebAppData"))
	key.Write([]byte(token))
	mac := hmac.New(sha256.New, key.Sum(nil))
	mac.Write([]byte(strings.Join(lines, "\n")))
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return "", nil
	}
	ts, err := strconv.ParseInt(v.Get("auth_date"), 10, 64)
	var user struct {
		ID int64 `json:"id"`
	}
	if err != nil || ts > now.Unix() || ts <= now.Unix()-300 || json.Unmarshal([]byte(v.Get("user")), &user) != nil || user.ID <= 0 {
		return "", nil
	}
	return strconv.FormatInt(user.ID, 10), sig
}
