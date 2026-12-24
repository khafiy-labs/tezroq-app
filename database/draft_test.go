package database

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// visitor is one HTTP client of the public store routes.
type visitor struct{ session, telegram string }

// checkDraft covers the draft row of the states in docs/product.md §3: only the
// owner and a current tester see the store, also on a direct request to the API.
// The store has a published product and the connected bot 9801. The function
// returns a check that everybody sees the store.
func checkDraft(t *testing.T, router http.Handler, owner, slug, product string, exec func(sql string)) (public func(state string)) {
	t.Helper()
	get := func(v visitor, path string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/api/v1/shop/"+path, nil)
		if v.session != "" {
			r.AddCookie(&http.Cookie{Name: "__Host-session", Value: v.session})
		}
		if v.telegram != "" {
			r.Header.Set("X-Telegram-User", v.telegram)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	// session opens a session that ends in the given time.
	session := func(name, provider, id, bot, left string) {
		t.Helper()
		// Each statement gets the store as $1.
		exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,bot_id,expires_at)
 SELECT sha256('draft-` + name + `'),'` + provider + `','` + id + `',` + bot + `,now()+interval '` + left + `' WHERE $1::uuid IS NOT NULL`)
	}
	session("tester", "telegram", "7801", "9801", "1 hour")
	session("shared", "telegram", "7801", "NULL", "1 hour")
	session("ended", "telegram", "7801", "9801", "-1 second")
	session("foreign", "telegram", "7801", "9899", "1 hour")
	session("stranger", "telegram", "7802", "9801", "1 hour")
	session("late", "telegram", "7803", "9801", "1 hour")
	session("nobody", "email", "draft-nobody@example.org", "NULL", "1 hour")
	session("staff", "email", "draft-staff@example.org", "NULL", "1 hour")
	exec(`WITH u AS (INSERT INTO tezroq.users(email) VALUES ('draft-staff@example.org') RETURNING id)
 INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) SELECT s.organization_id,s.id,u.id,'admin' FROM tezroq.stores s,u WHERE s.id=$1`)
	exec(`INSERT INTO tezroq.bot_testers(organization_id,store_id,telegram_id,invited_by,expires_at)
 SELECT m.organization_id,m.store_id,v.id,m.user_id,now()+v.left FROM tezroq.memberships m,(VALUES ('7801',interval '1 day'),('7803',interval '-1 second')) v(id,"left")
 WHERE m.store_id=$1 AND m.role='owner'`)

	paths := []string{"", "/products", "/products/" + product, "/categories"}
	refused := func(name string, v visitor) {
		t.Helper()
		for _, path := range paths {
			w, unknown := get(v, slug+path), get(v, "yoq-dokon"+path)
			if w.Code != 404 || unknown.Code != 404 || strings.Contains(w.Body.String(), "Tort") || !strings.Contains(w.Body.String(), "NOT_FOUND") {
				t.Errorf("%s reads %q of a draft: %d %s", name, path, w.Code, w.Body)
			}
			if w.Header().Get("Cache-Control") != unknown.Header().Get("Cache-Control") || w.Body.Len() != unknown.Body.Len() {
				t.Errorf("%s can tell %q of a draft from an unknown store: %s and %s", name, path, w.Body, unknown.Body)
			}
		}
	}
	admitted := func(name string, v visitor) {
		t.Helper()
		for i, want := range []string{`"state":"draft"`, "Tort", "Tort", "Tortlar"} {
			if w := get(v, slug+paths[i]); w.Code != 200 || !strings.Contains(w.Body.String(), want) || w.Header().Get("Cache-Control") != "no-store" {
				t.Errorf("%s cannot read %q of a draft: %d %s %v", name, paths[i], w.Code, w.Body, w.Header())
			}
		}
	}
	tester := visitor{"draft-tester", "7801"}
	for name, v := range map[string]visitor{
		"a person without a session":     {},
		"a person with a false header":   {"", "7801"},
		"a false session":                {"draft-false", "7801"},
		"a stranger":                     {"draft-stranger", "7802"},
		"a stranger as the tester":       {"draft-stranger", "7801"},
		"a tester without the header":    {"draft-tester", ""},
		"a tester of the past":           {"draft-late", "7803"},
		"an ended session":               {"draft-ended", "7801"},
		"a session of another bot":       {"draft-foreign", "7801"},
		"an owner of another store":      {"setup-carpenter", ""},
		"a seller without a user":        {"draft-nobody", ""},
		"an employee":                    {"draft-staff", ""},
		"an employee with a tester's ID": {"draft-staff", "7801"},
	} {
		refused(name, v)
	}
	admitted("the tester", tester)
	admitted("the tester of the shared bot", visitor{"draft-shared", "7801"})
	admitted("the owner", visitor{owner, ""})

	// The routes of a buyer do not tell more than the public ones.
	for _, path := range []string{"/me/orders", "/me/profile"} {
		for v, want := range map[visitor]int{{}: 401, {"draft-stranger", "7802"}: 404, {"draft-late", "7803"}: 404, tester: 200} {
			if w := get(v, slug+path); w.Code != want {
				t.Errorf("%v %s: got %d want %d", v, path, w.Code, want)
			}
		}
	}
	// A new token ends the sessions, and the end of the test ends the access.
	exec(`UPDATE tezroq.store_bots SET token_changed_at=now()+interval '1 minute' WHERE store_id=$1`)
	refused("a session of the old token", tester)
	exec(`UPDATE tezroq.store_bots SET token_changed_at=now()-interval '1 minute' WHERE store_id=$1`)
	admitted("the tester again", tester)
	exec(`DELETE FROM tezroq.bot_testers WHERE store_id=$1`)
	refused("a tester after the test", tester)

	return func(state string) {
		t.Helper()
		for i, want := range []string{`"state":"` + state + `"`, "Tort", "Tort", "Tortlar"} {
			for name, v := range map[string]visitor{"anybody": {}, "a stranger": {"draft-stranger", "7802"}, "an employee": {"draft-staff", ""}} {
				if w := get(v, slug+paths[i]); w.Code != 200 || !strings.Contains(w.Body.String(), want) {
					t.Errorf("%s cannot read %q of a store that is %s: %d %s", name, paths[i], state, w.Code, w.Body)
				}
			}
		}
	}
}
