package startup

import (
	"encoding/base64"
	"errors"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"log"
	"os"
)

type Config struct {
	Env, Database, Replicas, Token string
	// BotKey encrypts the tokens of the store bots. Nil disables them.
	BotKey []byte
	Send   integrations.Send
}

func Load() (Config, error) {
	c := Config{Env: os.Getenv("APP_ENV"), Database: os.Getenv("DATABASE_URL"), Replicas: os.Getenv("DB_REPLICAS"), Token: os.Getenv("TELEGRAM_BOT_TOKEN")}
	switch c.Env {
	case "", "local", "test", "staging", "production":
	default:
		return c, errors.New("invalid APP_ENV")
	}
	if c.Database == "" {
		return c, errors.New("missing DATABASE_URL")
	}
	if c.Token == "" {
		log.Print("Telegram delivery and login disabled")
	}
	if raw := os.Getenv("BOT_TOKEN_KEY"); raw == "" {
		log.Print("store bots disabled")
	} else if key, err := base64.StdEncoding.DecodeString(raw); err != nil || len(key) != 32 {
		return c, errors.New("BOT_TOKEN_KEY must be 32 bytes in base64")
	} else {
		c.BotKey = key
	}
	switch os.Getenv("LOGIN_MAIL") {
	case "":
		log.Print("email delivery disabled")
	case "local":
		dir := os.Getenv("LOGIN_DIR")
		if dir == "" || c.Env != "local" {
			return c, errors.New("local mail requires APP_ENV=local and LOGIN_DIR")
		}
		c.Send = integrations.Local(dir)
	case "smtp":
		host, user, password, from := os.Getenv("SMTP_HOST"), os.Getenv("SMTP_USER"), os.Getenv("SMTP_PASSWORD"), os.Getenv("SMTP_FROM")
		if host == "" || user == "" || password == "" || !integrations.Address(from) {
			return c, errors.New("invalid SMTP configuration")
		}
		c.Send = integrations.SMTP(host, user, password, from)
	default:
		return c, errors.New("invalid LOGIN_MAIL")
	}
	return c, nil
}
