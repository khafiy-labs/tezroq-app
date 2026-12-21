package database

import (
	"slices"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// rlsExempt lists global identity and permission catalog tables: they hold no
// tenant data, and one user can belong to many stores. Every other table in
// the tezroq schema must enable and force row level security.
var rlsExempt = []string{"identities", "login_links", "permissions", "role_permissions", "roles", "sessions", "users"}

func checkRowSecurity(t *testing.T, owner *pgxpool.Pool) {
	rows, err := owner.Query(t.Context(), `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='tezroq' AND c.relkind IN ('r','p') AND NOT (c.relrowsecurity AND c.relforcerowsecurity) ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	open, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	for _, table := range open {
		if !slices.Contains(rlsExempt, table) {
			t.Errorf("tezroq.%s does not enable and force row level security", table)
		}
	}
}
