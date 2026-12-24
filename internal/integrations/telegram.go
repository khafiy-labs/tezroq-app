package integrations

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

var username = regexp.MustCompile(`^[A-Za-z0-9_]{1,32}$`)

// Telegram returns the signed account and a canonical replay key. Anything
// invalid gives an empty account.
func Telegram(token, raw string, now time.Time) (login.Account, []byte) {
	v, err := url.ParseQuery(raw)
	if token == "" || err != nil {
		return login.Account{}, nil
	}
	sig, err := hex.DecodeString(v.Get("hash"))
	if err != nil || len(v["hash"]) != 1 {
		return login.Account{}, nil
	}
	v.Del("hash")
	var lines []string
	for k, values := range v {
		if len(values) != 1 || strings.ContainsAny(k, "=\r\n") || strings.ContainsAny(values[0], "\r\n") {
			return login.Account{}, nil
		}
		lines = append(lines, k+"="+values[0])
	}
	sort.Strings(lines)
	key := hmac.New(sha256.New, []byte("WebAppData"))
	key.Write([]byte(token))
	mac := hmac.New(sha256.New, key.Sum(nil))
	mac.Write([]byte(strings.Join(lines, "\n")))
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return login.Account{}, nil
	}
	ts, err := strconv.ParseInt(v.Get("auth_date"), 10, 64)
	var user struct {
		ID       int64  `json:"id"`
		First    string `json:"first_name"`
		Last     string `json:"last_name"`
		Username string `json:"username"`
	}
	if err != nil || ts > now.Unix() || ts <= now.Unix()-300 || json.Unmarshal([]byte(v.Get("user")), &user) != nil || user.ID <= 0 {
		return login.Account{}, nil
	}
	account := login.Account{ID: strconv.FormatInt(user.ID, 10), Name: displayName(user.First, user.Last)}
	if username.MatchString(user.Username) {
		account.Username = user.Username
	}
	return account, sig
}

// displayName joins the names on one line without control and format characters.
func displayName(first, last string) string {
	name := strings.Map(func(r rune) rune {
		switch {
		case unicode.IsSpace(r):
			return ' '
		case !unicode.IsPrint(r):
			return -1
		}
		return r
	}, first+" "+last)
	name = strings.Join(strings.Fields(name), " ")
	if r := []rune(name); len(r) > 130 {
		name = string(r[:130])
	}
	return name
}
