package integrations

import (
	"crypto/tls"
	"errors"
	"net"
	"net/mail"
	"net/smtp"
	"os"
	"strings"
	"time"
)

type Send func(to, link string) error

func Address(s string) bool {
	a, e := mail.ParseAddress(s)
	return e == nil && a.Address == s && !strings.ContainsAny(s, "\r\n<>") && len(s) <= 254
}

// Local writes private messages into an operator-owned development directory.
func Local(dir string) Send {
	return func(to, link string) error {
		f, e := os.CreateTemp(dir, "login-*.eml")
		if e != nil {
			return e
		}
		_, e = f.WriteString("To: " + to + "\r\nSubject: Tezroq\r\n\r\n" + link + "\r\n")
		return errors.Join(e, f.Close())
	}
}

func SMTP(host, user, password, from string) Send {
	return func(to, link string) error {
		if host == "" || user == "" || password == "" || !Address(from) {
			return errors.New("invalid SMTP configuration")
		}
		conn, e := tls.DialWithDialer(&net.Dialer{Timeout: 5 * time.Second}, "tcp", net.JoinHostPort(host, "465"), &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
		if e != nil {
			return e
		}
		defer conn.Close()
		if e = conn.SetDeadline(time.Now().Add(10 * time.Second)); e != nil {
			return e
		}
		c, e := smtp.NewClient(conn, host)
		if e != nil {
			return e
		}
		if e = c.Auth(smtp.PlainAuth("", user, password, host)); e != nil {
			return e
		}
		if e = c.Mail(from); e != nil {
			return e
		}
		if e = c.Rcpt(to); e != nil {
			return e
		}
		w, e := c.Data()
		if e != nil {
			return e
		}
		if _, e = w.Write([]byte("From: " + from + "\r\nTo: " + to + "\r\nSubject: Tezroq\r\n\r\n" + link + "\r\n")); e != nil {
			return e
		}
		return w.Close()
	}
}
