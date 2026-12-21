package login

import (
	"fmt"
	"net/http/httptest"
	"testing"
)

func TestProxyBoundary(t *testing.T) {
	r := httptest.NewRequest("POST", "/", nil)
	r.Header.Add("X-Forwarded-For", "192.0.2.1")
	r.Header.Add("X-Forwarded-For", "192.0.2.2, 198.51.100.3")
	for peer, want := range map[string]string{
		"203.0.113.1:42": "203.0.113.1",
		"[::1]:42":       "198.51.100.3",
		"127.0.0.1:42":   "198.51.100.3",
	} {
		r.RemoteAddr = peer
		if clientIP(r) != want {
			t.Fatal(peer)
		}
	}
}

func TestLimiterCapacity(t *testing.T) {
	var s Service
	for i := range 10001 {
		if !s.allow(fmt.Sprint(i), 20) {
			t.Fatal(i)
		}
	}
	if len(s.counts) > 10000 || !s.allow("telegram:1", 1) || s.allow("telegram:1", 1) || !s.allow("telegram:2", 1) {
		t.Fatal("key isolation")
	}
}
