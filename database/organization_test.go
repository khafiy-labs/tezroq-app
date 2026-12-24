package database

import (
	"crypto/sha256"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
)

func checkOrganization(t *testing.T, p *pgxpool.Pool, url string) {
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot inspect disposable database")
	}
	defer admin.Close(ctx)
	exec := func(sql string, args ...any) {
		if _, err := admin.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	const origin = "https://example.org"
	handler := organization.Create(p, origin)
	send := func(value, key, name string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "/api/v1/organizations", strings.NewReader(`{"name":"`+name+`"}`))
		req.Header.Set("Origin", origin)
		req.Header.Set("Idempotency-Key", key)
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: value})
		w := httptest.NewRecorder()
		handler(w, req)
		return w
	}
	post := func(value string, want int) {
		t.Helper()
		if w := send(value, "", "Atlas"); w.Code != want {
			t.Fatalf("got %d want %d: %s", w.Code, want, w.Body)
		}
	}
	session := func(value, email string) {
		t.Helper()
		sum := sha256.Sum256([]byte(value))
		exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email',$2)", sum[:], email)
	}
	tables := []string{"organizations", "stores", "branches", "warehouses", "memberships", "store_creations"}
	total := func() (n string) {
		t.Helper()
		query := "SELECT concat_ws(','"
		for _, table := range tables {
			query += ",(SELECT count(*) FROM tezroq." + table + ")"
		}
		if err := admin.QueryRow(ctx, query+")").Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	h := sha256.Sum256([]byte("fixture"))
	exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email','seller@example.org')", h[:])
	post("invalid", 401)
	exec("ALTER TABLE tezroq.memberships ADD CONSTRAINT reject_owner CHECK (false)")
	post("fixture", 500)
	for _, table := range append([]string{"users"}, tables...) {
		var empty bool
		if err := admin.QueryRow(ctx, "SELECT NOT EXISTS(SELECT FROM tezroq."+table+")").Scan(&empty); err != nil || !empty {
			t.Fatalf("rollback %s: %v", table, err)
		}
	}
	exec("ALTER TABLE tezroq.memberships DROP CONSTRAINT reject_owner")
	exec("UPDATE tezroq.sessions SET organizations=5 WHERE digest=$1", h[:])
	post("fixture", 429)
	exec("UPDATE tezroq.sessions SET organizations=0 WHERE digest=$1", h[:])
	post("fixture", 201)
	var count int
	err = admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.organizations o
 JOIN tezroq.stores s ON s.organization_id=o.id
 JOIN tezroq.branches b ON b.organization_id=o.id AND b.store_id=s.id
 JOIN tezroq.warehouses w ON w.branch_id=b.id AND w.store_id=s.id AND w.organization_id=o.id
 JOIN tezroq.memberships m ON m.organization_id=o.id AND m.store_id=s.id
 JOIN tezroq.users u ON u.id=m.user_id
 WHERE o.name='Atlas' AND s.name='Atlas' AND w.is_default AND m.role='owner' AND u.email='seller@example.org'`).Scan(&count)
	if err != nil || count != 1 {
		t.Fatalf("owner setup count %d: %v", count, err)
	}
	if err := p.QueryRow(ctx, "SELECT count(*) FROM tezroq.stores").Scan(&count); err != nil || count != 0 {
		t.Fatal("unscoped store access")
	}

	limited := func(value, key, name string) {
		t.Helper()
		before := total()
		if w := send(value, key, name); w.Code != 409 || !strings.Contains(w.Body.String(), `"STORE_LIMIT"`) {
			t.Fatalf("got %d: %s", w.Code, w.Body)
		}
		if after := total(); after != before {
			t.Fatalf("rows changed from %s to %s", before, after)
		}
	}
	// resumed expects the store that the account already owns.
	resumed := func(value, key, name, store string) {
		t.Helper()
		before := total()
		if w := send(value, key, name); w.Code != 200 || !strings.Contains(w.Body.String(), store) {
			t.Fatalf("got %d want store %s: %s", w.Code, store, w.Body)
		}
		if after := total(); after != before {
			t.Fatalf("rows changed from %s to %s", before, after)
		}
	}
	// The limit belongs to the account, so another session does not help.
	var atlas string
	if err := admin.QueryRow(ctx, "SELECT id::text FROM tezroq.stores WHERE name='Atlas'").Scan(&atlas); err != nil {
		t.Fatal(err)
	}
	session("second", "seller@example.org")
	resumed("fixture", "", "Atlas", atlas)
	resumed("second", "", "Boshqa", atlas)
	resumed("second", "late-key", "Atlas", atlas)

	// Parallel requests from two sessions create one store, and all of them get it.
	var race string
	for _, key := range []string{"", "retry"} {
		email := "race" + key + "@example.org"
		session(email+"1", email)
		session(email+"2", email)
		answers := make(chan *httptest.ResponseRecorder, 8)
		for i := range cap(answers) {
			go func() { answers <- send(email+string(rune('1'+i%2)), key, "Poyga") }()
		}
		codes, bodies := map[int]int{}, map[string]bool{}
		for range cap(answers) {
			w := <-answers
			codes[w.Code]++
			race = w.Body.String()
			bodies[race] = true
		}
		want := map[int]int{201: 1, 200: 7}
		if key != "" {
			// All of them are retries of one request.
			want = map[int]int{201: 8}
		}
		if !maps.Equal(codes, want) || len(bodies) != 1 {
			t.Fatalf("key %q: answers %v, stores %d", key, codes, len(bodies))
		}
	}
	// A late retry gets the same store. Another key or name is a new request.
	before := total()
	if w := send("raceretry@example.org1", "retry", " Poyga "); w.Code != 201 || total() != before {
		t.Fatalf("retry %d: %s", w.Code, w.Body)
	}
	resumed("raceretry@example.org1", "retry", "Boshqa", race)
	resumed("raceretry@example.org1", "other", "Poyga", race)
	if w := send("raceretry@example.org1", strings.Repeat("k", 129), "Poyga"); w.Code != 400 {
		t.Fatalf("long key %d", w.Code)
	}

	// join adds a member to the first store without the API.
	join := func(email, role string, blocked bool) {
		t.Helper()
		session(email, email)
		exec(`WITH u AS (INSERT INTO tezroq.users(email) VALUES ($1) RETURNING id)
 INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role,blocked_at)
 SELECT s.organization_id,s.id,u.id,$2,CASE WHEN $3 THEN now() END FROM tezroq.stores s,u WHERE s.name='Atlas'`, email, role, blocked)
	}
	leave := func(email string) {
		t.Helper()
		exec("DELETE FROM tezroq.memberships WHERE user_id=(SELECT id FROM tezroq.users WHERE email=$1)", email)
	}
	// Work in another store does not use the limit.
	join("worker@example.org", "seller", false)
	if w := send("worker@example.org", "", "Ishchi"); w.Code != 201 {
		t.Fatalf("employee got %d: %s", w.Code, w.Body)
	}
	// An owner from before the limit has no claim.
	join("legacy@example.org", "owner", false)
	resumed("legacy@example.org", "", "Ikkinchi", atlas)
	join("blocked-owner@example.org", "owner", true)
	limited("blocked-owner@example.org", "", "Ikkinchi")

	// The creator gives the store away. The claim still holds, and a retry does not open the store.
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role)
 SELECT s.organization_id,s.id,u.id,'owner' FROM tezroq.stores s,tezroq.users u
 WHERE s.name='Poyga' AND u.email='legacy@example.org'`)
	leave("raceretry@example.org")
	limited("raceretry@example.org1", "retry", "Poyga")

	// The API role sees no claim of another account.
	if err := p.QueryRow(ctx, "SELECT count(*) FROM tezroq.store_creations").Scan(&count); err != nil || count != 0 {
		t.Fatalf("unscoped claims %d: %v", count, err)
	}
}
