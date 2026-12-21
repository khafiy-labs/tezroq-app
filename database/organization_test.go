package database

import (
	"crypto/sha256"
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
	post := func(value string, want int) {
		req := httptest.NewRequest("POST", "/api/v1/organizations", strings.NewReader(`{"name":"Atlas"}`))
		req.Header.Set("Origin", origin)
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: value})
		w := httptest.NewRecorder()
		handler(w, req)
		if w.Code != want {
			t.Fatalf("got %d want %d", w.Code, want)
		}
	}
	h := sha256.Sum256([]byte("fixture"))
	exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email','seller@example.org')", h[:])
	post("invalid", 401)
	exec("ALTER TABLE tezroq.memberships ADD CONSTRAINT reject_owner CHECK (false)")
	post("fixture", 500)
	for _, table := range []string{"users", "organizations", "stores", "branches", "warehouses", "memberships"} {
		var empty bool
		if err := admin.QueryRow(ctx, "SELECT NOT EXISTS(SELECT FROM tezroq."+table+")").Scan(&empty); err != nil || !empty {
			t.Fatalf("rollback %s: %v", table, err)
		}
	}
	exec("ALTER TABLE tezroq.memberships DROP CONSTRAINT reject_owner")
	post("fixture", 201)
	exec("UPDATE tezroq.sessions SET organizations=5 WHERE digest=$1", h[:])
	post("fixture", 429)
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
}
