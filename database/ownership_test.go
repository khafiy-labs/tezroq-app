package database

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/operator"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// checkOwnership covers D01 and D02 of the product specification. Each user has
// two sessions: "name" and "name/2" stand for two devices.
func checkOwnership(t *testing.T, p *pgxpool.Pool, url string) {
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot inspect disposable database")
	}
	defer admin.Close(ctx)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := admin.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	text := func(sql string, args ...any) (out string) {
		t.Helper()
		if err := admin.QueryRow(ctx, sql, args...).Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	mail := func(user string) string { return "own-" + user + "@example.org" }
	for _, user := range []string{"boss", "worker", "clerk", "heir", "twin", "chain"} {
		for _, device := range []string{user, user + "/2"} {
			sum := sha256.Sum256([]byte("own-" + device))
			exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email',$2)", sum[:], mail(user))
		}
	}

	telegram := &fakeTelegram{secrets: map[string]string{}, fail: map[string]int{}}
	bots := &bot.Service{DB: p, Key: bot.NewKey(), Origin: platOrigin, Shared: 9100, Transport: telegram}
	stores := store.Handler{DB: p, Origin: platOrigin, Platform: "/platform/"}
	router := chi.NewRouter()
	router.Use(middleware.RequestID)
	stores.Register(router)
	operator.Register(router, stores, "/admin/", bots)
	bot.Register(router, stores, bots)
	router.Post("/api/v1/organizations", organization.Create(p, platOrigin))

	type answer struct {
		status int
		body   string
	}
	send := func(device, method, path, body, key string) answer {
		req := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		req.Header.Set("Origin", platOrigin)
		req.Header.Set("Idempotency-Key", key)
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "own-" + device})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return answer{w.Code, w.Body.String()}
	}
	call := func(device, method, path, body string, want int, contains ...string) string {
		t.Helper()
		got := send(device, method, path, body, "")
		if got.status != want {
			t.Fatalf("%s %s as %s: got %d want %d: %s", method, path, device, got.status, want, got.body)
		}
		for _, part := range contains {
			if !strings.Contains(got.body, part) {
				t.Fatalf("%s %s as %s: missing %s in %s", method, path, device, part, got.body)
			}
		}
		return got.body
	}
	type shop struct {
		Org string `json:"organization_id"`
		ID  string `json:"store_id"`
	}
	parse := func(body string) (s shop) {
		t.Helper()
		if json.Unmarshal([]byte(body), &s) != nil || s.ID == "" {
			t.Fatalf("no store in %s", body)
		}
		return s
	}
	create := func(device, name string, want int) shop {
		t.Helper()
		return parse(call(device, "POST", "organizations", `{"name":"`+name+`"}`, want))
	}
	// owned lists every store that the account opened or owns.
	owned := func(user string) string {
		t.Helper()
		return text(`SELECT coalesce(string_agg(id::text,',' ORDER BY id),'') FROM (
 SELECT c.store_id AS id FROM tezroq.store_creations c JOIN tezroq.users u ON u.id=c.user_id WHERE u.email=$1
 UNION SELECT m.store_id FROM tezroq.memberships m JOIN tezroq.users u ON u.id=m.user_id WHERE u.email=$1 AND m.role='owner') x`, mail(user))
	}
	role := func(user string, s shop) string {
		t.Helper()
		return text(`SELECT coalesce((SELECT m.role FROM tezroq.memberships m JOIN tezroq.users u ON u.id=m.user_id
 WHERE m.store_id=$1 AND u.email=$2),'')`, s.ID, mail(user))
	}
	// invite returns the body that accepts a new invitation.
	invite := func(user, role string, s shop, branches ...string) string {
		t.Helper()
		raw := sha256.Sum256([]byte("invitation " + user + role + s.ID))
		token := base64.RawURLEncoding.EncodeToString(raw[:])
		sum := sha256.Sum256([]byte(token))
		exec(`INSERT INTO tezroq.invitations(organization_id,store_id,email,role,branch_ids,token_digest,invited_by)
 SELECT $1::uuid,$2::uuid,$3::text,$4::text,$5::uuid[],$6::bytea,id FROM tezroq.users WHERE email=$7`, s.Org, s.ID, mail(user), role, append([]string{}, branches...), sum[:], mail("boss"))
		return `{"token":"` + token + `"}`
	}

	// D01: two devices start the store at the same time under different names.
	answers := make(chan answer, 8)
	for i := range cap(answers) {
		device := []string{"boss", "boss/2"}[i%2]
		go func() {
			answers <- send(device, "POST", "organizations", fmt.Sprintf(`{"name":"Boss %d"}`, i), fmt.Sprintf("key-%d", i))
		}()
	}
	codes, found := map[int]int{}, map[string]bool{}
	for range cap(answers) {
		a := <-answers
		codes[a.status]++
		found[a.body] = true
	}
	if !maps.Equal(codes, map[int]int{201: 1, 200: 7}) || len(found) != 1 {
		t.Fatalf("parallel drafts: %v, %d stores", codes, len(found))
	}
	boss := create("boss", "Boss", 200)
	if got := create("boss/2", "New organization", 200); got != boss || owned("boss") != boss.ID {
		t.Fatalf("resumed %v, want %v", got, boss)
	}
	// Both devices now work in the draft.
	for _, device := range []string{"boss", "boss/2"} {
		call(device, "GET", "store", "", 200, boss.ID)
	}
	// D01: a pause frees no place.
	exec("UPDATE tezroq.stores SET suspended_at=now(),suspended_reason='pause' WHERE id=$1", boss.ID)
	if got := create("boss", "Paused", 200); got != boss || owned("boss") != boss.ID {
		t.Fatalf("a paused store allowed %v", got)
	}
	exec("UPDATE tezroq.stores SET suspended_at=NULL,suspended_reason=NULL WHERE id=$1", boss.ID)

	// D02: an owner accepts a job in another store and keeps the own one.
	own := create("worker", "Worker", 201)
	branch := text("SELECT id::text FROM tezroq.branches WHERE store_id=$1", boss.ID)
	call("worker", "POST", "invitations/accept", invite("worker", "seller", boss, branch), 200, `"role":"seller"`)
	var list struct {
		Stores []store.Summary `json:"stores"`
	}
	if err := json.Unmarshal([]byte(call("worker", "GET", "stores", "", 200)), &list); err != nil {
		t.Fatal(err)
	}
	roles := map[string]string{}
	for _, s := range list.Stores {
		roles[s.StoreID] = s.Role
		if s.StoreID == boss.ID && slices.Contains(s.Permissions, "staff.manage") {
			t.Fatal("the job gives staff.manage")
		}
	}
	if !maps.Equal(roles, map[string]string{own.ID: "owner", boss.ID: "seller"}) {
		t.Fatalf("stores of the worker: %v", roles)
	}
	// The job grants only the role of the invitation.
	call("worker", "GET", "store", "", 200, boss.ID)
	call("worker", "GET", "staff", "", 403, "FORBIDDEN")
	call("worker", "PATCH", "store", `{"locale":"ru"}`, 403, "FORBIDDEN")
	// A bot of the other store stays out of reach from both stores.
	token := `{"token":"9201:ccccccccccccccccccccccccccccccccccc"}`
	edit := `{"expected_version":1,"name_uz":"Boshqa"}`
	refuseBot := func(status int, code string) {
		t.Helper()
		call("worker", "PUT", "platform/stores/"+boss.ID+"/bot", token, 404)
		call("worker", "PATCH", "stores/"+boss.ID+"/bot", edit, status, code)
		if n := text("SELECT count(*)::text FROM tezroq.store_bots WHERE store_id=$1", boss.ID); n != "0" {
			t.Fatalf("%s foreign bots", n)
		}
	}
	refuseBot(403, "FORBIDDEN")
	call("worker", "POST", "session/store", fmt.Sprintf(`{"organization_id":%q,"store_id":%q}`, own.Org, own.ID), 200)
	refuseBot(404, "STORE_NOT_FOUND")
	call("worker", "GET", "staff", "", 403, "STORE_OPENING_REQUIRED")
	// Ownership is verified after the shops have first opened; no client data is used.
	exec("UPDATE tezroq.store_setups SET launched_at=now() WHERE store_id IN ($1,$2)", own.ID, boss.ID)
	call("worker", "GET", "staff", "", 200)
	if len(telegram.calls) != 0 {
		t.Fatalf("refused bots reached Telegram: %v", telegram.calls)
	}

	// D02: an employee without a store opens an own one.
	call("clerk", "POST", "invitations/accept", invite("clerk", "courier", boss), 200)
	clerk := create("clerk", "Clerk", 201)
	if clerk == boss || role("clerk", clerk) != "owner" || role("clerk", boss) != "courier" {
		t.Fatal("the own store changed the job")
	}
	create("clerk/2", "Clerk 2", 200)

	// The owner role goes through the same limit: a role change and an invitation.
	worker := text("SELECT id::text FROM tezroq.users WHERE email=$1", mail("worker"))
	call("boss", "PATCH", "staff/"+worker, `{"role":"owner"}`, 409, "STORE_LIMIT")
	if got := role("worker", boss); got != "seller" {
		t.Fatalf("role after a refused transfer: %s", got)
	}
	call("boss", "PATCH", "staff/"+worker, `{"role":"admin"}`, 200)
	offer := invite("boss", "owner", own)
	call("boss", "POST", "invitations/accept", offer, 409, "STORE_LIMIT")
	if role("boss", own) != "" || text("SELECT count(*)::text FROM tezroq.invitations WHERE store_id=$1 AND accepted_at IS NULL", own.ID) != "1" {
		t.Fatal("a refused invitation changed data")
	}

	// A free account can receive the store. It then has no place for another one.
	call("heir", "POST", "invitations/accept", invite("heir", "courier", boss), 200)
	heir := text("SELECT id::text FROM tezroq.users WHERE email=$1", mail("heir"))
	call("boss", "PATCH", "staff/"+heir, `{"role":"owner"}`, 200, `"role":"owner"`)
	if got := create("heir", "Heir", 200); got != boss {
		t.Fatalf("the new owner got %v", got)
	}
	// The first owner opened a store once, so the transfer frees no place.
	call("heir", "DELETE", "staff/"+text("SELECT id::text FROM tezroq.users WHERE email=$1", mail("boss")), "", 200)
	call("boss", "POST", "organizations", `{"name":"Second"}`, 409, "STORE_LIMIT")
	// The same store can come back, because it already counts.
	call("boss", "POST", "invitations/accept", invite("boss", "owner", boss), 200)
	if got := owned("boss"); got != boss.ID {
		t.Fatalf("stores of the first owner: %s", got)
	}

	// A new store and a received store race for the only place.
	offer = invite("twin", "owner", boss)
	twin := make(chan answer, 2)
	go func() { twin <- send("twin", "POST", "organizations", `{"name":"Twin"}`, "") }()
	go func() { twin <- send("twin/2", "POST", "invitations/accept", offer, "") }()
	first, second := <-twin, <-twin
	if got := []int{first.status, second.status}; !slices.Contains([]string{"[200 200]", "[201 409]", "[409 201]"}, fmt.Sprint(got)) {
		t.Fatalf("race of ownership: %v %s %s", got, first.body, second.body)
	}
	if got := owned("twin"); got == "" || strings.Contains(got, ",") {
		t.Fatalf("stores after the race: %q", got)
	}

	// A higher limit needs only another value.
	one := create("chain", "Chain", 201)
	exec("UPDATE tezroq.users SET max_owned_stores=2 WHERE email=$1", mail("chain"))
	next := send("chain", "POST", "organizations", `{"name":"Chain 2"}`, "chain-2")
	again := send("chain/2", "POST", "organizations", `{"name":"Chain 2"}`, "chain-2")
	if next.status != 201 || next != again || parse(next.body) == one {
		t.Fatalf("second store: %v %v", next, again)
	}
	if got := create("chain", "Chain 3", 200); got != one {
		t.Fatalf("third store: %v", got)
	}
	if n := text("SELECT count(*)::text FROM tezroq.store_creations c JOIN tezroq.users u ON u.id=c.user_id WHERE u.email=$1", mail("chain")); n != "2" {
		t.Fatalf("%s stores with a limit of 2", n)
	}
	if _, err := p.Exec(ctx, "UPDATE tezroq.users SET max_owned_stores=9"); err == nil {
		t.Fatal("the API role changed the limit")
	}
}
