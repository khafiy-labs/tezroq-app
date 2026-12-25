package integrations

import (
	"bytes"
	"crypto/rand"
	"crypto/tls"
	"errors"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"os"
	"strings"
	"time"
)

type Send func(to, subject, text string) error

const LoginSubject = "Tijoratchi: kirish · вход"

func LoginText(link string) string {
	return "Tijoratchi boshqaruv paneliga kirish uchun havolani oching. Havola 10 daqiqa ishlaydi.\n" +
		"Откройте ссылку, чтобы войти в панель управления Tijoratchi. Ссылка действует 10 минут.\n\n" + link +
		"\n\nAgar siz so‘ramagan bo‘lsangiz, xatga e’tibor bermang.\nЕсли вы не запрашивали вход, проигнорируйте письмо.\n"
}

const InviteSubject = "Tijoratchi: do‘konga taklif · приглашение в магазин"

func InviteText(link string) string {
	return "Sizni Tijoratchi do‘koniga xodim sifatida taklif qilishdi. Havola 7 kun ishlaydi.\n" +
		"Вас пригласили в магазин Tijoratchi как сотрудника. Ссылка действует 7 дней.\n\n" + link +
		"\n\nShu email bilan kiring. Agar taklifni kutmagan bo‘lsangiz, xatga e’tibor bermang.\n" +
		"Войдите с этим адресом почты. Если вы не ждали приглашения, проигнорируйте письмо.\n"
}

func message(from, to, subject, text string, now time.Time) ([]byte, error) {
	var b bytes.Buffer
	domain := from[strings.LastIndexByte(from, '@')+1:]
	for _, h := range [][2]string{
		{"From", from}, {"To", to}, {"Subject", mime.QEncoding.Encode("utf-8", subject)},
		{"Date", now.Format(time.RFC1123Z)}, {"Message-ID", "<" + rand.Text() + "@" + domain + ">"},
		{"MIME-Version", "1.0"}, {"Content-Type", "text/plain; charset=utf-8"},
		{"Content-Transfer-Encoding", "quoted-printable"},
	} {
		b.WriteString(h[0] + ": " + h[1] + "\r\n")
	}
	b.WriteString("\r\n")
	body := quotedprintable.NewWriter(&b)
	_, err := body.Write([]byte(text))
	err = errors.Join(err, body.Close())
	return b.Bytes(), err
}

func Address(s string) bool {
	a, e := mail.ParseAddress(s)
	return e == nil && a.Address == s && !strings.ContainsAny(s, "\r\n<>") && len(s) <= 254
}

// Local writes private messages into an operator-owned development directory.
func Local(dir string) Send {
	return func(to, subject, text string) error {
		f, e := os.CreateTemp(dir, "login-*.eml")
		if e != nil {
			return e
		}
		_, e = f.WriteString("To: " + to + "\r\nSubject: " + subject + "\r\n\r\n" + text + "\r\n")
		return errors.Join(e, f.Close())
	}
}

func SMTP(host, user, password, from string) Send {
	return func(to, subject, text string) error {
		if host == "" || user == "" || password == "" || !Address(from) {
			return errors.New("invalid SMTP configuration")
		}
		data, e := message(from, to, subject, text, time.Now())
		if e != nil {
			return e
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
		if _, e = w.Write(data); e != nil {
			return e
		}
		return w.Close()
	}
}
