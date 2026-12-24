package webhook

import (
	"encoding/json"
	"testing"
)

// Only the own card, sent by the account itself, proves a phone.
func TestOwnPhone(t *testing.T) {
	const private = `"chat":{"id":5,"type":"private"},"from":{"id":5}`
	for body, want := range map[string]string{
		`{"message":{` + private + `,"contact":{"phone_number":"998901234567","user_id":5}}}`:                                  "998901234567",
		`{"message":{` + private + `,"contact":{"phone_number":"998901234567","user_id":6}}}`:                                  "",
		`{"message":{` + private + `,"contact":{"phone_number":"998901234567"}}}`:                                              "",
		`{"message":{` + private + `,"forward_origin":{"type":"user"},"contact":{"phone_number":"998901234567","user_id":5}}}`: "",
		`{"message":{"chat":{"id":-5,"type":"group"},"from":{"id":5},"contact":{"phone_number":"998901234567","user_id":5}}}`:  "",
		`{"message":{"chat":{"id":5,"type":"private"},"from":{"id":6},"contact":{"phone_number":"998901234567","user_id":6}}}`: "",
	} {
		var u update
		if err := json.Unmarshal([]byte(body), &u); err != nil {
			t.Fatal(err)
		}
		if !u.shares() {
			t.Errorf("%s: no contact", body)
		} else if id, phone := u.ownPhone(); phone != want || (id == 5) != (want != "") {
			t.Errorf("%s: %d %q", body, id, phone)
		}
	}
	if (update{}).shares() {
		t.Error("an empty update has a contact")
	}
}
