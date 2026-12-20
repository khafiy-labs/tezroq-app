package inventory

import (
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

func TestInventoryCapacity(t *testing.T) {
	r := chi.NewRouter()
	slots := make(chan struct{}, 1)
	register(r, store.Handler{}, slots)
	slots <- struct{}{}
	for _, want := range []int{429, 401} {
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest("GET", "/api/v1/stores/example/inventory", nil))
		if w.Code != want {
			t.Fatalf("got %d, want %d", w.Code, want)
		}
		if want == 429 {
			<-slots
		}
	}
}
