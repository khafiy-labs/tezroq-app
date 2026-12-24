package webhook

import (
	"encoding/json"
	"testing"
	"time"
)

func TestFlood(t *testing.T) {
	var f flood
	now := time.Unix(1000, 0)
	for i := range maxUpdates + 1 {
		if ok, first := f.admit(1, 5, now); ok != (i < maxUpdates) || first == ok {
			t.Fatal(i)
		}
	}
	if ok, first := f.admit(1, 5, now); ok || first {
		t.Fatal("the sender must learn about the limit only once")
	}
	admit := func(bot, sender int64, at time.Time) bool { ok, _ := f.admit(bot, sender, at); return ok }
	if !admit(2, 5, now) || !admit(1, 6, now) || !admit(1, 5, now.Add(time.Minute)) {
		t.Fatal("the limit of one account stopped another update")
	}
}

// Only a private chat of the sender names an account.
func TestSender(t *testing.T) {
	for body, want := range map[string]int64{
		`{"message":{"chat":{"id":5,"type":"private"},"from":{"id":5}}}`:        5,
		`{"message":{"chat":{"id":5,"type":"private"},"from":{"id":6}}}`:        0,
		`{"message":{"chat":{"id":-5,"type":"group"},"from":{"id":6}}}`:         0,
		`{"my_chat_member":{"chat":{"id":5,"type":"private"},"from":{"id":5}}}`: 5,
		`{"my_chat_member":{"chat":{"id":-5,"type":"group"},"from":{"id":5}}}`:  0,
		`{"callback_query":{"id":"x","from":{"id":7}}}`:                         7,
		`{}`: 0,
	} {
		var u update
		if err := json.Unmarshal([]byte(body), &u); err != nil {
			t.Fatal(err)
		}
		if id, _ := u.sender(); id != want {
			t.Errorf("%s: %d", body, id)
		}
	}
}
