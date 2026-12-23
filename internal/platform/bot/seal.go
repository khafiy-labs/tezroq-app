package bot

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strconv"
)

// KeySize is the length of BOT_TOKEN_KEY in bytes.
const KeySize = 32

var errSealed = errors.New("bot token cannot be opened")

func derive(key []byte, parts ...string) []byte {
	mac := hmac.New(sha256.New, key)
	for _, part := range parts {
		mac.Write([]byte(part))
		mac.Write([]byte{0})
	}
	return mac.Sum(nil)
}

func aead(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(derive(key, "token"))
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func owner(org, shop string, bot int64) []byte {
	return []byte(org + "/" + shop + "/" + strconv.FormatInt(bot, 10))
}

func seal(key []byte, org, shop string, bot int64, token string) ([]byte, error) {
	box, err := aead(key)
	if err != nil {
		return nil, err
	}
	return box.Seal(nil, nil, []byte(token), owner(org, shop, bot)), nil
}

func open(key []byte, org, shop string, bot int64, sealed []byte) (string, error) {
	box, err := aead(key)
	if err != nil {
		return "", err
	}
	token, err := box.Open(nil, nil, sealed, owner(org, shop, bot))
	if err != nil {
		return "", errSealed
	}
	return string(token), nil
}

// webhookSecret needs no storage. It changes when the bot moves to another store.
func webhookSecret(key []byte, org, shop string, bot int64) string {
	return hex.EncodeToString(derive(key, "webhook", string(owner(org, shop, bot))))
}

// NewKey returns a random key for tests and tools.
func NewKey() []byte {
	key := make([]byte, KeySize)
	_, _ = rand.Read(key)
	return key
}
