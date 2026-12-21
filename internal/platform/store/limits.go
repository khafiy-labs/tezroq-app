package store

import "sync"

// Bound concurrent requests per API process across all sessions of a user.
type userLimit struct {
	mu     sync.Mutex
	counts map[string]int
}

func (l *userLimit) acquire(user string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.counts == nil {
		l.counts = make(map[string]int)
	}
	if l.counts[user] >= 2 {
		return false
	}
	l.counts[user]++
	return true
}
func (l *userLimit) release(user string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.counts[user]--
	if l.counts[user] == 0 {
		delete(l.counts, user)
	}
}

var uploads, streams userLimit
