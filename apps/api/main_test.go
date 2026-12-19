package main

import (
	"context"
	"errors"
	"net/http/httptest"
	"testing"
)

func TestHealth(t *testing.T) {
	for _, tc := range []struct {
		path    string
		offline bool
		status  int
	}{
		{"/health/live", true, 200},
		{"/health/ready", true, 503},
		{"/health/ready", false, 200},
	} {
		handler := health(func(ctx context.Context) error {
			if tc.path == "/health/live" {
				t.Fatal("liveness queried database")
			}
			if _, ok := ctx.Deadline(); !ok {
				t.Fatal("missing deadline")
			}
			if tc.offline {
				return errors.New("offline")
			}
			return nil
		})
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest("GET", tc.path, nil))
		if w.Code != tc.status || w.Header().Get("X-Request-ID") == "" {
			t.Errorf("%+v: %d %v", tc, w.Code, w.Header())
		}
	}
}
