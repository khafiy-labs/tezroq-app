package payment

import (
	"github.com/go-chi/chi/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestUnsignedCallback(t *testing.T) {
	r := chi.NewRouter()
	Register(r, store.Handler{}, Sandbox{Fake: Fake{Secret: make([]byte, 32)}})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/webhooks/payments/sandbox/shop", strings.NewReader("{}")))
	if w.Code != 422 || !strings.Contains(w.Body.String(), "message_key") {
		t.Fatal(w.Code, w.Body)
	}
}
