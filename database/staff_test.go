package database

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

const seedAtlasUser = "a0000000-0000-4000-8000-000000000002"

func checkStaff(t *testing.T, p *pgxpool.Pool, url string) {
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot inspect disposable database")
	}
	defer admin.Close(ctx)
	if _, err := admin.Exec(ctx, multistoreSeed); err != nil {
		t.Fatal(err)
	}
	emails := map[string]string{"atlas": "atlas@example.org", "new": "new-seller@example.org",
		"stranger": "stranger@example.org", "late": "late@example.org", "gone": "gone@example.org"}
	for u := range seedStaff {
		emails[u] = email(u)
	}
	for u, e := range emails {
		h := sha256.Sum256([]byte("staff-" + u))
		if _, err := admin.Exec(ctx, "INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email',$2)", h[:], e); err != nil {
			t.Fatal(err)
		}
	}

	// Special permissions per role: cost, refund, export, plan, roles, staff.
	special := []access.Action{access.ProductCostRead, access.OrderRefund, access.ReportExport,
		access.PlanManage, access.RoleManage, access.StaffManage}
	for role, want := range map[string]string{
		"multi": "111111", "admin": "111001", "finance": "111000",
		"seller": "000000", "warehouse": "000000", "courier": "000000",
	} {
		err := pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
			if err := store.Scope(ctx, tx, seedStaff[role], seedAtlas, seedChil); err != nil {
				return err
			}
			m, err := access.Load(ctx, tx, seedAtlas, seedChil, seedStaff[role])
			if err != nil {
				return err
			}
			got := ""
			for _, a := range special {
				got += map[bool]string{true: "1", false: "0"}[m.Allows(a)]
			}
			if got != want {
				return fmt.Errorf("%s special permissions %s, want %s", role, got, want)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}

	router := chi.NewRouter()
	router.Use(middleware.RequestID)
	mailed := map[string]string{}
	store.Handler{DB: p, Origin: origin, Invite: func(to, token string) error {
		mailed[to] = token
		if to == emails["gone"] {
			return errors.New("mail unavailable")
		}
		return nil
	}}.Register(router)
	call := func(method, path, user, body string) (int, map[string]any) {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Origin", origin)
		req.Header.Set("X-Request-ID", "staff-test")
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "staff-" + user})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		out := map[string]any{}
		json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	code := func(out map[string]any) string {
		e, _ := out["error"].(map[string]any)
		c, _ := e["code"].(string)
		if f, _ := e["field"].(string); f != "" {
			c += ":" + f
		}
		return c
	}
	expect := func(method, path, user, body string, status int, errCode string) map[string]any {
		t.Helper()
		got, out := call(method, path, user, body)
		if got != status || code(out) != errCode {
			t.Fatalf("%s %s %s as %s: %d %s %v, want %d %s", method, path, body, user, got, code(out), out, status, errCode)
		}
		return out
	}
	switchBody := fmt.Sprintf(`{"organization_id":%q,"store_id":%q}`, seedAtlas, seedChil)
	for _, u := range []string{"multi", "atlas", "admin", "seller", "courier"} {
		expect("POST", "/api/v1/session/store", u, switchBody, 200, "")
	}
	for _, role := range []string{"seller", "courier"} {
		out := expect("GET", "/api/v1/stores/"+seedChil+"/dashboard", role, "", 200, "")
		if out["orders"] != false || out["finance"] != false || len(out["trend"].([]any)) != 0 {
			t.Fatalf("restricted member %s received store-wide trend", role)
		}
	}
	d1, d2 := seedBranches[seedChil][0], seedBranches[seedChil][1]

	// T01: the dashboard refresh endpoint must deny foreign requests even
	// when the client negotiates SSE. There is no dedicated stream yet.
	req := httptest.NewRequest("GET", "/api/v1/stores/"+seedBahorSt+"/dashboard", nil)
	req.Header.Set("Accept", "text/event-stream")
	req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "staff-multi"})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	var rejection map[string]any
	if rec.Code != 404 || strings.Contains(rec.Header().Get("Content-Type"), "text/event-stream") ||
		json.Unmarshal(rec.Body.Bytes(), &rejection) != nil || len(rejection) != 1 || code(rejection) != "STORE_NOT_FOUND" {
		t.Fatal("T01 foreign dashboard must return only a denial")
	}

	// Listing and changing staff needs staff.manage.
	expect("GET", "/api/v1/staff", "seller", "", 403, "FORBIDDEN")
	out := expect("GET", "/api/v1/staff", "admin", "", 200, "")
	if n := len(out["members"].([]any)); n != 7 {
		t.Fatalf("admin sees %d members, want 7", n)
	}
	expect("POST", "/api/v1/staff/invitations", "seller", `{"email":"x@example.org","role":"courier"}`, 403, "FORBIDDEN")

	// Invitation validation.
	expect("POST", "/api/v1/staff/invitations", "admin", `{"email":"x@example.org","role":"seller"}`, 422, "INVALID_STAFF:branch_ids")
	invite := func(user, mail, role string, branches ...string) map[string]any {
		t.Helper()
		b, _ := json.Marshal(map[string]any{"email": mail, "role": role, "branch_ids": append([]string{}, branches...)})
		_, out := call("POST", "/api/v1/staff/invitations", user, string(b))
		return out
	}
	for _, c := range []struct {
		user, mail, role string
		branches         []string
		want             string
	}{
		{"admin", "boss@example.org", "owner", nil, "FORBIDDEN"},
		{"admin", "boss@example.org", "admin", nil, "FORBIDDEN"},
		{"admin", "not an email", "seller", nil, "INVALID_STAFF:email"},
		{"admin", "x@example.org", "king", nil, "INVALID_STAFF:role"},
		{"admin", "x@example.org", "seller", nil, "INVALID_STAFF:branch_ids"},
		{"admin", "x@example.org", "finance", []string{d1}, "INVALID_STAFF:branch_ids"},
		{"admin", "x@example.org", "seller", []string{seedBranches[seedYunus][0]}, "INVALID_STAFF:branch_ids"},
		{"admin", "x@example.org", "seller", []string{"nope"}, "INVALID_STAFF:branch_ids"},
		{"admin", "Chilonzor-Courier@example.org", "courier", nil, "ALREADY_MEMBER"},
	} {
		if got := code(invite(c.user, c.mail, c.role, c.branches...)); got != c.want {
			t.Errorf("invite %s as %s by %s: %s, want %s", c.mail, c.role, c.user, got, c.want)
		}
	}

	// One-time invitation for a seller limited to branch d1.
	out = invite("admin", emails["new"], "seller", d1)
	var recorded bool
	err = admin.QueryRow(ctx, `SELECT EXISTS (
 SELECT FROM tezroq.audit_log a JOIN tezroq.invitations i
 ON (a.organization_id,a.store_id,a.resource_id)=(i.organization_id,i.store_id,i.id)
 WHERE a.organization_id=$1 AND a.store_id=$2 AND a.actor_id=$3
 AND a.request_id='staff-test' AND a.created_at <= clock_timestamp()
 AND a.resource='invitations' AND a.action='INSERT'
 AND a.diff->'role'->>'after'='seller'
 AND a.diff - ARRAY['role','branch_ids','accepted_at','revoked_at'] = '{}'::jsonb)`,
		seedAtlas, seedChil, seedStaff["admin"]).Scan(&recorded)
	if err != nil || !recorded {
		t.Fatalf("missing sanitized invitation event: %v", err)
	}
	for _, stmt := range []string{"UPDATE tezroq.audit_log SET diff='{}'", "DELETE FROM tezroq.audit_log", "INSERT INTO tezroq.audit_log DEFAULT VALUES"} {
		var denied *pgconn.PgError
		if _, err := p.Exec(ctx, stmt); !errors.As(err, &denied) || denied.Code != "42501" {
			t.Fatalf("expected audit permission denial: %v", err)
		}
	}
	token, _ := out["token"].(string)
	if len(token) != 43 {
		t.Fatalf("invitation reply %v", out)
	}
	if out["email_sent"] != true || mailed[emails["new"]] != token {
		t.Fatalf("invitation email %v", out)
	}
	if got := code(invite("admin", strings.ToUpper(emails["new"]), "courier")); got != "INVITATION_PENDING:email" {
		t.Fatalf("second open invitation: %s", got)
	}
	var stored []byte
	if err := admin.QueryRow(ctx, "SELECT token_digest FROM tezroq.invitations WHERE email = $1", emails["new"]).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if sum := sha256.Sum256([]byte(token)); string(stored) != string(sum[:]) {
		t.Fatal("invitation keeps more than the token digest")
	}
	accept := func(user, tok string) (int, map[string]any) {
		return call("POST", "/api/v1/invitations/accept", user, fmt.Sprintf(`{"token":%q}`, tok))
	}
	if got, out := accept("stranger", token); got != 404 {
		t.Fatalf("another email accepts the invitation: %d %v", got, out)
	}
	if got, out := accept("new", token); got != 200 || out["role"] != "seller" {
		t.Fatalf("accept: %d %v", got, out)
	}
	if got, _ := accept("new", token); got != 404 {
		t.Fatalf("invitation accepted twice: %d", got)
	}
	out = expect("GET", "/api/v1/branches", "new", "", 200, "")
	if b := out["branches"].([]any); len(b) != 1 || b[0].(map[string]any)["id"] != d1 {
		t.Fatalf("new seller sees branches %v", b)
	}
	var newID string
	if err := admin.QueryRow(ctx, "SELECT id::text FROM tezroq.users WHERE email = $1", emails["new"]).Scan(&newID); err != nil {
		t.Fatal(err)
	}

	// Revoked and expired invitations cannot be accepted.
	out = invite("admin", emails["gone"], "courier")
	gone, _ := out["token"].(string)
	if gone == "" || out["email_sent"] != false {
		t.Fatalf("failed invitation email %v", out)
	}
	expect("DELETE", "/api/v1/staff/invitations/"+out["id"].(string), "seller", "", 403, "FORBIDDEN")
	expect("DELETE", "/api/v1/staff/invitations/"+out["id"].(string), "admin", "", 200, "")
	expect("DELETE", "/api/v1/staff/invitations/"+out["id"].(string), "admin", "", 404, "INVITATION_NOT_FOUND")
	if got, _ := accept("gone", gone); got != 404 {
		t.Fatalf("revoked invitation accepted: %d", got)
	}
	out = invite("admin", emails["late"], "courier")
	late, _ := out["token"].(string)
	if _, err := admin.Exec(ctx, "UPDATE tezroq.invitations SET expires_at = now() - interval '1 second' WHERE email = $1", emails["late"]); err != nil {
		t.Fatal(err)
	}
	if got, _ := accept("late", late); got != 404 {
		t.Fatalf("expired invitation accepted: %d", got)
	}
	if out := invite("admin", emails["late"], "courier"); out["token"] == nil {
		t.Fatalf("expired invitation blocks a new one: %v", out)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO tezroq.invitations(organization_id,store_id,email,role,token_digest,invited_by,revoked_at)
 SELECT $1,$2,'quota'||n||'@example.org','courier',sha256(('quota'||n)::bytea),$3,now() FROM generate_series(1,50) n`,
		seedAtlas, seedChil, seedMulti); err != nil {
		t.Fatal(err)
	}
	if got := code(invite("admin", "x@example.org", "courier")); got != "INVITATION_LIMIT" {
		t.Fatalf("daily invitation limit: %s", got)
	}
	// RLS alone hides another store's invitations.
	err = pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, seedMulti, seedAtlas, seedYunus); err != nil {
			return err
		}
		var n int
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM tezroq.invitations").Scan(&n); err != nil {
			return err
		}
		if n != 0 {
			return fmt.Errorf("RLS shows %d foreign invitations", n)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// Blocking takes access away until the member is unblocked.
	staff := "/api/v1/staff/" + newID
	expect("PATCH", staff, "seller", `{"blocked":true}`, 403, "FORBIDDEN")
	expect("PATCH", staff, "admin", `{"blocked":true}`, 200, "")
	expect("GET", "/api/v1/store", "new", "", 409, "STORE_NOT_SELECTED")
	granted := expect("GET", "/api/v1/stores", "multi", "", 200, "")["stores"].([]any)[0].(map[string]any)
	if list, _ := granted["permissions"].([]any); !slices.Contains(list, any("staff.manage")) {
		t.Fatalf("owner permissions %v", granted)
	}
	if out := expect("GET", "/api/v1/stores", "new", "", 200, ""); len(out["stores"].([]any)) != 0 {
		t.Fatalf("blocked member lists %v", out["stores"])
	}
	expect("POST", "/api/v1/session/store", "new", switchBody, 404, "STORE_NOT_FOUND")
	expect("PATCH", staff, "admin", `{"blocked":false}`, 200, "")
	expect("GET", "/api/v1/store", "new", "", 200, "")
	expect("PATCH", "/api/v1/staff/"+seedMulti, "multi", `{"blocked":true}`, 422, "INVALID_STAFF:blocked")
	expect("PATCH", "/api/v1/staff/"+seedMulti, "admin", `{"blocked":true}`, 403, "FORBIDDEN")
	expect("PATCH", "/api/v1/staff/"+seedStaff["finance"], "admin", `{"role":"admin"}`, 403, "FORBIDDEN")
	expect("PATCH", "/api/v1/staff/"+seedStaff["warehouse"], "seller", `{"role":"courier"}`, 403, "FORBIDDEN")
	expect("PATCH", "/api/v1/staff/"+seedYunus, "admin", `{"blocked":true}`, 404, "MEMBER_NOT_FOUND")

	// Permission updates: branches, then a role without branch scope.
	out = expect("PATCH", staff, "admin", fmt.Sprintf(`{"branch_ids":[%q,%q]}`, d1, d2), 200, "")
	if b := out["branch_ids"].([]any); len(b) != 2 {
		t.Fatalf("branch update %v", out)
	}
	out = expect("PATCH", staff, "admin", `{"role":"finance"}`, 200, "")
	if b := out["branch_ids"].([]any); out["role"] != "finance" || len(b) != 0 {
		t.Fatalf("role update keeps branches %v", out)
	}
	expect("PATCH", staff, "admin", fmt.Sprintf(`{"branch_ids":[%q]}`, d1), 422, "INVALID_STAFF:branch_ids")
	expect("GET", "/api/v1/staff", "new", "", 403, "FORBIDDEN")
	if out := expect("PATCH", staff, "multi", `{"role":"admin"}`, 200, ""); out["role"] != "admin" {
		t.Fatalf("owner grants admin: %v", out)
	}
	expect("GET", "/api/v1/staff", "new", "", 200, "")

	// T10: repeat the successful read with the same session after demotion.
	expect("PATCH", staff, "multi", `{"role":"finance"}`, 200, "")
	denied := expect("GET", "/api/v1/staff", "new", "", 403, "FORBIDDEN")
	if len(denied) != 1 {
		t.Fatal("T10 unexpected data beside error")
	}
	expect("PATCH", "/api/v1/staff/"+seedStaff["warehouse"], "new", `{"role":"courier"}`, 403, "FORBIDDEN")
	expect("PATCH", staff, "multi", `{"role":"admin"}`, 200, "")

	// Removal.
	expect("DELETE", "/api/v1/staff/"+seedStaff["courier"], "seller", "", 403, "FORBIDDEN")
	expect("DELETE", "/api/v1/staff/"+seedStaff["courier"], "admin", "", 200, "")
	expect("GET", "/api/v1/store", "courier", "", 409, "STORE_NOT_SELECTED")
	expect("DELETE", "/api/v1/staff/"+seedStaff["courier"], "admin", "", 404, "MEMBER_NOT_FOUND")

	// Two concurrent demotions of the two owners: the second waits for the
	// first and then fails, whatever the HTTP layer does.
	tx1, err := p.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx1.Rollback(ctx)
	if err := store.Scope(ctx, tx1, seedMulti, seedAtlas, seedChil); err != nil {
		t.Fatal(err)
	}
	if _, err := tx1.Exec(ctx, "UPDATE tezroq.memberships SET role = 'admin' WHERE store_id = $1 AND user_id = $2", seedChil, seedAtlasUser); err != nil {
		t.Fatal(err)
	}
	second := make(chan error, 1)
	go func() {
		second <- pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
			if err := store.Scope(ctx, tx, seedAtlasUser, seedAtlas, seedChil); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, "DELETE FROM tezroq.memberships WHERE store_id = $1 AND user_id = $2", seedChil, seedMulti)
			return err
		})
	}()
	waiting := false
	for range 100 {
		var n int
		if err := admin.QueryRow(ctx, "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted").Scan(&n); err != nil {
			t.Fatal(err)
		}
		if waiting = n > 0; waiting {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !waiting {
		t.Fatal("second owner change did not wait for the first")
	}
	if err := tx1.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	var pg *pgconn.PgError
	if err := <-second; !errors.As(err, &pg) || pg.ConstraintName != "last_owner" {
		t.Fatalf("second owner change: %v", err)
	}
	if _, err := admin.Exec(ctx, "UPDATE tezroq.memberships SET role = 'owner' WHERE store_id = $1 AND user_id = $2", seedChil, seedAtlasUser); err != nil {
		t.Fatal(err)
	}

	// The same race through the API: each owner demotes the other.
	var wg sync.WaitGroup
	results := make([]string, 2)
	for i, c := range [][2]string{{"multi", seedAtlasUser}, {"atlas", seedMulti}} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req := httptest.NewRequest("PATCH", "/api/v1/staff/"+c[1], strings.NewReader(`{"role":"admin"}`))
			req.Header.Set("Origin", origin)
			req.Header.Set("X-Request-ID", "staff-test")
			req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "staff-" + c[0]})
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			out := map[string]any{}
			json.Unmarshal(w.Body.Bytes(), &out)
			results[i] = fmt.Sprintf("%d%s", w.Code, code(out))
		}()
	}
	wg.Wait()
	slices.Sort(results)
	// The loser either hits LAST_OWNER, or lost owner rights first (403).
	if results[0] != "200" || (results[1] != "409LAST_OWNER" && results[1] != "403FORBIDDEN") {
		t.Fatalf("parallel demotions: %v", results)
	}
	var owners int
	if err := admin.QueryRow(ctx, "SELECT count(*) FROM tezroq.memberships WHERE store_id = $1 AND role = 'owner' AND blocked_at IS NULL", seedChil).Scan(&owners); err != nil || owners != 1 {
		t.Fatalf("owners after race = %d: %v", owners, err)
	}
	var last string
	if err := admin.QueryRow(ctx, "SELECT user_id::text FROM tezroq.memberships WHERE store_id = $1 AND role = 'owner'", seedChil).Scan(&last); err != nil {
		t.Fatal(err)
	}
	lastUser := map[string]string{seedMulti: "multi", seedAtlasUser: "atlas"}[last]
	expect("DELETE", "/api/v1/staff/"+last, lastUser, "", 409, "LAST_OWNER")
	expect("PATCH", "/api/v1/staff/"+last, lastUser, `{"role":"admin"}`, 409, "LAST_OWNER")
}
