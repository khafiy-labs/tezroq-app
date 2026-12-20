package database

import (
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

//go:embed seed/multistore.sql
var multistoreSeed string

// Fixed IDs from seed/multistore.sql.
const (
	seedMulti   = "a0000000-0000-4000-8000-000000000001"
	seedAtlas   = "b0000000-0000-4000-8000-000000000001"
	seedBahor   = "b0000000-0000-4000-8000-000000000002"
	seedChil    = "c0000000-0000-4000-8000-000000000001"
	seedYunus   = "c0000000-0000-4000-8000-000000000002"
	seedBahorSt = "c0000000-0000-4000-8000-000000000003"
)

var seedBranches = map[string][]string{
	seedChil:    {"d0000000-0000-4000-8000-000000000001", "d0000000-0000-4000-8000-000000000002"},
	seedYunus:   {"d0000000-0000-4000-8000-000000000003"},
	seedBahorSt: {"d0000000-0000-4000-8000-000000000004", "d0000000-0000-4000-8000-000000000005"},
}

func checkMultiStore(t *testing.T, p *pgxpool.Pool, url string) {
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot inspect disposable database")
	}
	defer admin.Close(ctx)
	for range 2 { // the seed is idempotent
		if _, err := admin.Exec(ctx, multistoreSeed); err != nil {
			t.Fatal(err)
		}
	}
	t.Run("catalog", func(t *testing.T) { checkCatalog(t, p) })
	t.Run("reservations", func(t *testing.T) { checkReservations(t, p, admin) })
	t.Run("product quota", func(t *testing.T) { checkQuota(t, p, admin) })
	var counts string
	err = admin.QueryRow(ctx, `SELECT format('%s/%s/%s/%s', count(DISTINCT s.organization_id), count(DISTINCT s.id),
 (SELECT count(*) FROM tezroq.branches WHERE id::text LIKE 'd0000000-%'), count(*) FILTER (WHERE m.user_id = $1))
 FROM tezroq.stores s JOIN tezroq.memberships m ON (m.organization_id, m.store_id) = (s.organization_id, s.id)
 WHERE s.id::text LIKE 'c0000000-%'`, seedMulti).Scan(&counts)
	if err != nil || counts != "2/3/5/3" {
		t.Fatalf("seed orgs/stores/branches/multi memberships = %s: %v", counts, err)
	}
	for _, u := range []string{"multi", "atlas", "bahor"} {
		h := sha256.Sum256([]byte("seed-" + u))
		if _, err := admin.Exec(ctx, "INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email',$2)", h[:], u+"@example.org"); err != nil {
			t.Fatal(err)
		}
	}

	router := chi.NewRouter()
	store.Handler{DB: p, Origin: origin}.Register(router)
	call := func(method, path, user, body string) (int, map[string]any) {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Origin", origin)
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "seed-" + user})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		out := map[string]any{}
		json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	switchTo := func(user, org, id string) int {
		t.Helper()
		code, _ := call("POST", "/api/v1/session/store", user, fmt.Sprintf(`{"organization_id":%q,"store_id":%q}`, org, id))
		return code
	}
	listed := func(user, path, key, field string) []string {
		t.Helper()
		code, out := call("GET", path, user, "")
		if code != 200 {
			t.Fatalf("%s %s: %d %v", user, path, code, out)
		}
		var ids []string
		for _, x := range out[key].([]any) {
			ids = append(ids, x.(map[string]any)[field].(string))
		}
		slices.Sort(ids)
		return ids
	}

	stores := [][2]string{{seedAtlas, seedChil}, {seedAtlas, seedYunus}, {seedBahor, seedBahorSt}}
	access := map[string][]string{
		"multi": {seedChil, seedYunus, seedBahorSt},
		"atlas": {seedChil, seedYunus},
		"bahor": {seedBahorSt},
	}
	for user, allowed := range access {
		if got := listed(user, "/api/v1/stores", "stores", "store_id"); !slices.Equal(got, allowed) {
			t.Fatalf("%s lists %v, want %v", user, got, allowed)
		}
		for _, target := range stores {
			want := 404
			if slices.Contains(allowed, target[1]) {
				want = 200
			}
			if got := switchTo(user, target[0], target[1]); got != want {
				t.Fatalf("%s switch to %s: %d want %d", user, target[1], got, want)
			}
			if want != 200 {
				continue
			}
			// Only the active store's branches; any other branch is 404.
			if got := listed(user, "/api/v1/branches", "branches", "id"); !slices.Equal(got, seedBranches[target[1]]) {
				t.Fatalf("%s in %s sees branches %v", user, target[1], got)
			}
			for storeID, branches := range seedBranches {
				for _, b := range branches {
					want := 404
					if storeID == target[1] {
						want = 200
					}
					if code, out := call("GET", "/api/v1/branches/"+b, user, ""); code != want {
						t.Fatalf("%s in %s reads branch %s: %d want %d %v", user, target[1], b, code, want, out)
					}
				}
			}
		}
	}

	// RLS alone hides foreign branches, without the handlers' WHERE clauses.
	err = pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, seedMulti, seedAtlas, seedChil); err != nil {
			return err
		}
		var visible []string
		rows, err := tx.Query(ctx, "SELECT id::text FROM tezroq.branches ORDER BY id")
		if err != nil {
			return err
		}
		if visible, err = pgx.CollectRows(rows, pgx.RowTo[string]); err != nil {
			return err
		}
		if !slices.Equal(visible, seedBranches[seedChil]) {
			return fmt.Errorf("RLS shows branches %v", visible)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// Fixture for the catalog writer, which owns its insert in the same transaction.
func checkQuota(t *testing.T, p *pgxpool.Pool, admin *pgx.Conn) {
	ctx := t.Context()
	exec := func(sql string) {
		if _, err := admin.Exec(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	exec(`CREATE TABLE public.product_fixture(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
 GRANT INSERT ON public.product_fixture TO tezroq_api;
 UPDATE tezroq.stores SET product_limit=10,monthly_product_limit=9 WHERE id='` + seedChil + `'`)
	attempt := func(failure error) error {
		return WithinTx(ctx, p, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `SELECT set_config('app.organization_id',$1,true),set_config('app.store_id',$2,true)`, seedAtlas, seedChil); err != nil {
				return err
			}
			if err := store.ConsumeProduct(ctx, tx, seedAtlas, seedChil); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, "INSERT INTO public.product_fixture DEFAULT VALUES")
			if err == nil {
				return failure
			}
			return err
		})
	}
	injected := errors.New("abort creation")
	if err := attempt(injected); !errors.Is(err, injected) {
		t.Fatal(err)
	}
	create := func() error { return attempt(nil) }
	for range 9 {
		if err := create(); err != nil {
			t.Fatal(err)
		}
	}
	if err := create(); !errors.Is(err, store.ErrProductLimit) {
		t.Fatalf("monthly cap: %v", err)
	}
	exec("UPDATE tezroq.quota_usage SET month_start=month_start-interval '1 month'")
	start := make(chan struct{})
	results := make(chan error, 2)
	for range 2 {
		go func() { <-start; results <- create() }()
	}
	close(start)
	a, b := <-results, <-results
	if a != nil {
		a, b = b, a
	}
	if a != nil || !errors.Is(b, store.ErrProductLimit) {
		t.Fatalf("9/10: %v, %v", a, b)
	}
	exec("UPDATE tezroq.stores SET product_limit=5 WHERE id='" + seedChil + "'")
	if err := create(); !errors.Is(err, store.ErrProductLimit) {
		t.Fatalf("downgrade: %v", err)
	}
	var ok bool
	if err := admin.QueryRow(ctx, `SELECT count(*)=2 AND sum(products)=10 AND (SELECT count(*) FROM public.product_fixture)=10 FROM tezroq.quota_usage`).Scan(&ok); err != nil || !ok {
		t.Fatalf("usage or records changed: %v", err)
	}
}
