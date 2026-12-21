package store

import "testing"

func TestConcurrentRequests(t *testing.T) {
	var l userLimit
	if !l.acquire("one") || !l.acquire("one") || l.acquire("one") || !l.acquire("two") {
		t.Fatal("per-user isolation")
	}
	l.release("one")
	if !l.acquire("one") {
		t.Fatal("permit leaked")
	}
}
