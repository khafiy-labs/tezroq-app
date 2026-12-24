package database

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	urlpkg "net/url"
	"slices"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Staff of Atlas Chilonzor from seed/multistore.sql.
var seedStaff = map[string]string{
	"multi":     seedMulti,
	"admin":     "a0000000-0000-4000-8000-000000000004",
	"seller":    "a0000000-0000-4000-8000-000000000005",
	"warehouse": "a0000000-0000-4000-8000-000000000006",
	"finance":   "a0000000-0000-4000-8000-000000000007",
	"courier":   "a0000000-0000-4000-8000-000000000008",
}

func email(user string) string {
	if user == "multi" {
		return "multi@example.org"
	}
	return "chilonzor-" + user + "@example.org"
}

func checkRoles(t *testing.T, p *pgxpool.Pool, url string) {
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot inspect disposable database")
	}
	defer admin.Close(ctx)
	if _, err := admin.Exec(ctx, multistoreSeed); err != nil {
		t.Fatal(err)
	}
	for u := range seedStaff {
		h := sha256.Sum256([]byte("role-" + u))
		if _, err := admin.Exec(ctx, "INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email',$2)", h[:], email(u)); err != nil {
			t.Fatal(err)
		}
	}
	var roles int
	if err := admin.QueryRow(ctx, "SELECT count(*) FROM tezroq.roles").Scan(&roles); err != nil || roles != 6 {
		t.Fatalf("standard roles = %d: %v", roles, err)
	}
	// Only catalog roles are accepted.
	_, err = admin.Exec(ctx, `INSERT INTO tezroq.memberships VALUES ($1, $2, $3, 'king')`, seedBahor, seedBahorSt, seedStaff["admin"])
	if err == nil {
		t.Fatal("unknown role accepted")
	}

	// The permission matrix as Load reads it from the catalog.
	members := map[string]access.Member{}
	for u, id := range seedStaff {
		err := pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
			if err := store.Scope(ctx, tx, id, seedAtlas, seedChil); err != nil {
				return err
			}
			m, err := access.Load(ctx, tx, seedAtlas, seedChil, id)
			members[u] = m
			return err
		})
		if err != nil {
			t.Fatalf("load %s: %v", u, err)
		}
	}
	d1, d2 := seedBranches[seedChil][0], seedBranches[seedChil][1]
	for _, c := range []struct {
		user   string
		action access.Action
		target access.Target
		want   bool
	}{
		{"multi", access.RoleManage, access.Target{}, true},
		{"multi", access.PlanManage, access.Target{}, true},
		{"admin", access.StoreSettingsUpdate, access.Target{}, true},
		{"admin", access.RoleManage, access.Target{}, false},
		{"admin", access.PlanManage, access.Target{}, false},
		{"seller", access.ProductCostRead, access.Target{}, false},
		{"seller", access.OrderRefund, access.Target{}, false},
		{"seller", access.ReportExport, access.Target{}, false},
		{"seller", access.OrderCreate, access.Target{BranchID: d1}, true},
		{"seller", access.OrderCreate, access.Target{BranchID: d2}, false},
		{"warehouse", access.OrderRefund, access.Target{}, false},
		{"warehouse", access.InventoryAdjust, access.Target{BranchID: d2}, true},
		{"warehouse", access.InventoryAdjust, access.Target{BranchID: d1}, false},
		{"finance", access.ProductCostRead, access.Target{}, true},
		{"finance", access.OrderRefund, access.Target{BranchID: d1}, true},
		{"finance", access.ReportExport, access.Target{}, true},
		{"finance", access.RoleManage, access.Target{}, false},
		{"multi", access.FinanceSettings, access.Target{}, true},
		{"finance", access.FinanceSettings, access.Target{}, true},
		{"admin", access.FinanceSettings, access.Target{}, false},
		{"seller", access.FinanceSettings, access.Target{}, false},
		{"seller", access.ChatWrite, access.Target{}, true},
		{"seller", access.ChatDelete, access.Target{}, false},
		{"finance", access.ChatRead, access.Target{}, false},
		{"courier", access.ChatRead, access.Target{}, false},
		{"courier", access.DeliveryRead, access.Target{AssigneeID: seedStaff["courier"]}, true},
		{"courier", access.DeliveryUpdate, access.Target{AssigneeID: seedStaff["courier"]}, true},
		{"courier", access.DeliveryRead, access.Target{AssigneeID: seedStaff["seller"]}, false},
		{"courier", access.DeliveryRead, access.Target{}, false},
		{"courier", access.OrderRead, access.Target{}, false},
		{"courier", access.ProductCostRead, access.Target{}, false},
	} {
		if got := members[c.user].Can(c.action, c.target); got != c.want {
			t.Errorf("%s %s %+v = %v, want %v", c.user, c.action, c.target, got, c.want)
		}
	}
	// Every permission in the catalog is a known Action.
	var unknown []string
	rows, err := admin.Query(ctx, "SELECT code FROM tezroq.permissions ORDER BY code")
	if err != nil {
		t.Fatal(err)
	}
	codes, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	for _, code := range codes {
		if !members["multi"].Allows(access.Action(code)) {
			unknown = append(unknown, code)
		}
	}
	if len(codes) != 28 || len(unknown) > 0 {
		t.Fatalf("owner lacks %v of %d permissions", unknown, len(codes))
	}

	router := chi.NewRouter()
	objects := &fakeMedia{onPut: func() {
		if p.Stat().AcquiredConns() != 0 {
			t.Error("object PUT held pool connection")
		}
	}}
	handler := store.Handler{DB: p, Origin: origin, Media: objects}
	handler.Register(router)
	inventory.Register(router, handler)
	call := func(method, path, user, body string) (int, map[string]any) {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Origin", origin)
		req.Header.Set("Content-Type", "image/webp")
		if strings.HasSuffix(path, "/complete") {
			req.Body = io.NopCloser(&checkedReader{strings.NewReader(body), func() {
				if p.Stat().AcquiredConns() != 0 {
					t.Error("body read held pool connection")
				}
			}})
		}
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "role-" + user})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		out := map[string]any{}
		json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	for u := range seedStaff {
		body := fmt.Sprintf(`{"organization_id":%q,"store_id":%q}`, seedAtlas, seedChil)
		if code, out := call("POST", "/api/v1/session/store", u, body); code != 200 {
			t.Fatalf("%s cannot switch to Atlas Chilonzor: %d %v", u, code, out)
		}
	}
	base := "/api/v1/stores/" + seedChil + "/media/"
	if code, _ := call("POST", base+"uploads", "seller", ""); code != 403 {
		t.Fatal("seller upload", code)
	}
	code, out := call("POST", base+"uploads", "multi", "")
	if code != 201 {
		t.Fatal("reservation", code, out)
	}
	path := base + out["id"].(string)
	raw, _ := hex.DecodeString("524946461e000000574542505650384c110000002f000000000750b18675acff8188e87f0000")
	if code, _ := call("POST", path+"/complete", "multi", string(raw)); code != 200 {
		t.Fatal("complete", code)
	}
	if code, out := call("GET", path, "admin", ""); code != 404 || out["url"] != nil || objects.signed != 2 {
		t.Fatal("foreign media", code)
	}
	if code, _ := call("GET", path, "multi", ""); code != 200 {
		t.Fatal("owner", code)
	}
	var temporary bool
	if err := admin.QueryRow(ctx, "SELECT expires_at>now() AND mime IS NOT NULL FROM tezroq.media WHERE id=$1", out["id"]).Scan(&temporary); err != nil || !temporary {
		t.Fatalf("completed unattached upload must retain TTL: %v", err)
	}
	// Complete an upload but abandon the form; cleanup must also remove both
	// objects of this completed orphan after its TTL.
	if _, err := admin.Exec(ctx, "UPDATE tezroq.media SET expires_at=now()-interval '1 second' WHERE id=$1", out["id"]); err != nil {
		t.Fatal(err)
	}
	if code, _ := call("GET", path, "multi", ""); code != 404 {
		t.Fatal("expired upload still readable", code)
	}
	_, pending := call("POST", base+"uploads", "multi", "")
	if _, err := admin.Exec(ctx, "UPDATE tezroq.media SET expires_at=now() WHERE id=$1", pending["id"]); err != nil {
		t.Fatal(err)
	}
	objects.fail = true
	if handler.Cleanup(ctx) == nil {
		t.Fatal("lost cleanup error")
	}
	objects.fail = false
	if err := handler.Cleanup(ctx); err != nil || objects.deleted != 2 {
		t.Fatal("cleanup retry", err, objects.deleted)
	}
	if err := handler.Cleanup(ctx); err != nil || objects.deleted != 4 {
		t.Fatal("completed orphan cleanup", err, objects.deleted)
	}
	var remaining int
	if err := admin.QueryRow(ctx, "SELECT count(*) FROM tezroq.media WHERE id IN ($1::uuid,$2::uuid)", out["id"], pending["id"]).Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("expired rows remain: %d %v", remaining, err)
	}
	// The temporary quota is scoped to owner/store, not to the login session.
	// Use the disposable database fixture, without uploading real objects.
	if _, err := admin.Exec(ctx, "INSERT INTO tezroq.media(organization_id,store_id,owner_id) SELECT $1::uuid,$2::uuid,$3::uuid FROM generate_series(1,100)", seedAtlas, seedChil, seedMulti); err != nil {
		t.Fatal(err)
	}
	if code, out := call("POST", base+"uploads", "multi", ""); code != 429 || out["error"].(map[string]any)["code"] != "UPLOAD_LIMIT" {
		t.Fatalf("temporary quota not enforced independently of session: %d %v", code, out)
	}
	if _, err := admin.Exec(ctx, "DELETE FROM tezroq.media WHERE organization_id=$1 AND store_id=$2 AND owner_id=$3 AND mime IS NULL AND expires_at IS NOT NULL", seedAtlas, seedChil, seedMulti); err != nil {
		t.Fatal(err)
	}
	errCode := func(out map[string]any) string {
		e, _ := out["error"].(map[string]any)
		s, _ := e["code"].(string)
		return s
	}
	// Only owner and admin change store settings.
	for u, want := range map[string]int{"multi": 200, "admin": 200, "seller": 403, "warehouse": 403, "finance": 403, "courier": 403} {
		code, out := call("PATCH", "/api/v1/store", u, `{"locale":"uz-Latn"}`)
		if code != want || (want == 403 && errCode(out) != "FORBIDDEN") {
			t.Errorf("%s PATCH /api/v1/store: %d %v, want %d", u, code, out, want)
		}
	}
	// Branch-scoped members list and read only their branches.
	for u, want := range map[string][]string{"multi": {d1, d2}, "admin": {d1, d2}, "finance": {d1, d2}, "seller": {d1}, "warehouse": {d2}} {
		code, out := call("GET", "/api/v1/branches", u, "")
		if code != 200 {
			t.Fatalf("%s lists branches: %d %v", u, code, out)
		}
		var got []string
		for _, x := range out["branches"].([]any) {
			got = append(got, x.(map[string]any)["id"].(string))
		}
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Errorf("%s lists branches %v, want %v", u, got, want)
		}
		for _, b := range []string{d1, d2} {
			code, _ := call("GET", "/api/v1/branches/"+b, u, "")
			if want := map[bool]int{true: 200, false: 404}[slices.Contains(want, b)]; code != want {
				t.Errorf("%s reads branch %s: %d, want %d", u, b, code, want)
			}
		}
	}
	if code, out := call("GET", "/api/v1/branches", "courier", ""); code != 403 || errCode(out) != "FORBIDDEN" {
		t.Errorf("courier lists branches: %d %v", code, out)
	}
	// Warehouses follow the same branch scope and never cross stores.
	const first = "e0000000-0000-4000-8000-000000000001"
	var second string
	if err := admin.QueryRow(ctx, `INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,name)
 VALUES ($1,$2,$3,'Ikkinchi ombor') RETURNING id`, seedAtlas, seedChil, d2).Scan(&second); err != nil {
		t.Fatal(err)
	}
	stock := "/api/v1/stores/" + seedChil + "/inventory/warehouses"
	for u, want := range map[string][]string{"multi": {first, second}, "admin": {first, second}, "seller": {first}, "warehouse": {second}} {
		code, out := call("GET", stock, u, "")
		if code != 200 {
			t.Fatalf("%s lists warehouses: %d %v", u, code, out)
		}
		var got []string
		for _, x := range out["items"].([]any) {
			x := x.(map[string]any)
			got = append(got, x["id"].(string))
			names := [2]any{x["name"], x["branch_name"]}
			if len(x) != 3 || names != map[string][2]any{first: {"Chilonzor ombori", "Chilonzor bozori"}, second: {"Ikkinchi ombor", "Chilonzor 9-kvartal"}}[x["id"].(string)] {
				t.Errorf("warehouse %v", x)
			}
		}
		if !slices.Equal(got, want) || out["next_cursor"] != "" {
			t.Errorf("%s lists warehouses %v, want %v", u, out, want)
		}
	}
	_, out = call("GET", stock+"?limit=1", "multi", "")
	next := urlpkg.QueryEscape(out["next_cursor"].(string))
	if _, out = call("GET", stock+"?limit=1&cursor="+next, "multi", ""); len(out["items"].([]any)) != 1 || out["items"].([]any)[0].(map[string]any)["id"] != second || out["next_cursor"] != "" {
		t.Errorf("second warehouse page: %v", out)
	}
	if code, out := call("GET", stock, "courier", ""); code != 403 || errCode(out) != "FORBIDDEN" {
		t.Errorf("courier lists warehouses: %d %v", code, out)
	}
	if code, _ := call("GET", "/api/v1/stores/"+seedYunus+"/inventory/warehouses", "multi", ""); code != 404 {
		t.Errorf("warehouses of an inactive store: %d", code)
	}
	if _, err := admin.Exec(ctx, "DELETE FROM tezroq.warehouses WHERE id=$1", second); err != nil {
		t.Fatal(err)
	}
	if code, _ := call("GET", "/api/v1/store", "courier", ""); code != 200 {
		t.Errorf("courier reads store: %d", code)
	}

	// RLS alone hides and protects another store's branch scopes.
	err = pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, seedMulti, seedAtlas, seedYunus); err != nil {
			return err
		}
		var n int
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM tezroq.member_scopes").Scan(&n); err != nil {
			return err
		}
		if n != 0 {
			return fmt.Errorf("RLS shows %d foreign branch scopes", n)
		}
		// A savepoint keeps the expected failure from aborting tx.
		sp, err := tx.Begin(ctx)
		if err != nil {
			return err
		}
		defer sp.Rollback(ctx)
		if _, err := sp.Exec(ctx, "INSERT INTO tezroq.member_scopes VALUES ($1, $2, $3, $4)", seedAtlas, seedChil, seedStaff["seller"], d2); err == nil {
			return fmt.Errorf("api role wrote another store's member_scopes")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

type fakeMedia struct {
	onPut           func()
	signed, deleted int
	fail            bool
}

func (f *fakeMedia) Put(context.Context, string, string, []byte) error {
	if f.onPut != nil {
		f.onPut()
	}
	return nil
}
func (f *fakeMedia) URL(context.Context, string) (string, error) { f.signed++; return "temporary", nil }
func (f *fakeMedia) Delete(context.Context, string) error {
	if f.fail {
		return context.DeadlineExceeded
	}
	f.deleted++
	return nil
}

type checkedReader struct {
	source io.Reader
	check  func()
}

func (r *checkedReader) Read(b []byte) (int, error) { r.check(); return r.source.Read(b) }
