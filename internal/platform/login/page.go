package login

import (
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"html"
	"net/http"
)

//go:embed page.css
var pageStyle string

//go:embed page.js
var pageScript string

func source(content string) string {
	sum := sha256.Sum256([]byte(content))
	return "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
}

func (s *Service) page() http.HandlerFunc {
	body := []byte(`<!doctype html><html lang="uz"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Tijoratchi</title><link rel="icon" href="/favicon.ico?v=3" sizes="any"><link rel="icon" href="/favicon.svg?v=3" type="image/svg+xml"><style>` + pageStyle +
		`</style><main><h1>Tijoratchi</h1><p role="status">Kirishni tasdiqlang. · Подтвердите вход.</p><button type="button">Kirish · Войти</button><a hidden href="` +
		html.EscapeString(s.adminPath()) + `">Boshqaruv panelini ochish · Открыть панель управления</a></main><script>` + pageScript + `</script></html>`)
	policy := "default-src 'none'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; style-src " +
		source(pageStyle) + "; script-src " + source(pageScript)
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", policy)
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Frame-Options", "DENY")
		_, _ = w.Write(body)
	}
}
