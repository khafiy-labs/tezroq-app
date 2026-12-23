package login

import (
	"fmt"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
)

func TestProxyBoundary(t *testing.T) {
	r := httptest.NewRequest("POST", "/", nil)
	r.Header.Add("X-Forwarded-For", "192.0.2.1")
	r.Header.Add("X-Forwarded-For", "192.0.2.2, 198.51.100.3")
	s := Service{Proxies: []netip.Prefix{netip.MustParsePrefix("172.16.0.0/12")}}
	for peer, want := range map[string]string{
		"203.0.113.1:42": "203.0.113.1",
		"[::1]:42":       "198.51.100.3",
		"127.0.0.1:42":   "198.51.100.3",
		"172.18.0.1:42":  "198.51.100.3",
		"192.168.0.1:42": "192.168.0.1",
	} {
		r.RemoteAddr = peer
		if s.clientIP(r) != want {
			t.Fatal(peer)
		}
	}
}

func TestPage(t *testing.T) {
	s := Service{Admin: "/admin/"}
	w := httptest.NewRecorder()
	s.page()(w, httptest.NewRequest("GET", "/login", nil))
	body, policy := w.Body.String(), w.Header().Get("Content-Security-Policy")
	if !strings.Contains(body, `href="/admin/"`) || !strings.Contains(body, `rel="icon"`) || !strings.Contains(policy, "img-src 'self'") || !strings.Contains(policy, source(pageScript)) || strings.Contains(policy, "unsafe") {
		t.Fatal("login page")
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
