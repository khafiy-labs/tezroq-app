package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Clients depend on these exact bodies.
func TestErrorBodies(t *testing.T) {
	r := httptest.NewRequest("GET", "/", nil)
	current := NewProblem(r, "catalog", 409, "PRICE_CHANGED")
	current.Extra = map[string]any{"current": nil}
	for want, e := range map[string]interface{ WriteError(http.ResponseWriter) }{
		`{"error":{"code":"SLUG_TAKEN","field":"slug"}}`:                                                                      &Error{409, "SLUG_TAKEN", "slug"},
		`{"error":{"code":"FORBIDDEN"}}`:                                                                                      &Error{Status: 403, Code: "FORBIDDEN"},
		`{"error":{"code":"NOT_FOUND","fields":[],"message_key":"cart.not_found","request_id":""}}`:                           NewProblem(r, "cart", 404, ""),
		`{"current":null,"error":{"code":"PRICE_CHANGED","fields":[],"message_key":"catalog.price_changed","request_id":""}}`: current,
	} {
		w := httptest.NewRecorder()
		e.WriteError(w)
		if got := strings.TrimSpace(w.Body.String()); got != want || w.Header().Get("Content-Type") != "application/json" {
			t.Errorf("got %s, want %s", got, want)
		}
	}
}

func TestLimiter(t *testing.T) {
	l := NewLimiter(1)
	calls := 0
	h := l.Wrap("cart", "", func(http.ResponseWriter, *http.Request) { calls++ })
	serve := func() int {
		w := httptest.NewRecorder()
		h(w, httptest.NewRequest("GET", "/", nil))
		return w.Code
	}
	l <- struct{}{}
	if serve() != 429 || calls != 0 {
		t.Fatal("full limiter admitted a request")
	}
	<-l
	if serve() != 200 || serve() != 200 || calls != 2 {
		t.Fatal("slot leaked")
	}
}
