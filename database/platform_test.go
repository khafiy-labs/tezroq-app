package database

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/operator"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

const (
	platOrg    = "10000000-0000-4000-8000-0000000000e1"
	platShop   = "20000000-0000-4000-8000-0000000000e1"
	platOther  = "20000000-0000-4000-8000-0000000000e2"
	platBranch = "40000000-0000-4000-8000-0000000000e1"
	platOwner  = "30000000-0000-4000-8000-0000000000e1"
	platStaff  = "30000000-0000-4000-8000-0000000000e2"
	platRoot   = "platform-root"
	platSeller = "platform-seller"
	platOrigin = "https://platform.example.org"
)

func denied(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && pg.Code == "42501"
}

// asActor runs fn like an API request of the authenticated user.
func asActor(ctx context.Context, p *pgxpool.Pool, actor string, fn func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
		if err := tenant.Audit(ctx, tx, actor, "platform-test"); err != nil {
			return err
		}
		return fn(tx)
	})
}

func checkSupport(t *testing.T, p *pgxpool.Pool, url string) {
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
	exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,'plat-owner@example.org'),($2,'plat-root@example.org')`, platOwner, platStaff)
	exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,'Plat')`, platOrg)
	exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,'Plat one','plat-one'),($1,$3,'Plat two','plat-two')`, platOrg, platShop, platOther)
	exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Main')`, platOrg, platShop, platBranch)
	exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,name,is_default) VALUES ($1,$2,$3,'Main',true)`, platOrg, platShop, platBranch)
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$4,'owner'),($1,$3,$4,'owner')`, platOrg, platShop, platOther, platOwner)
	for cookie, email := range map[string]string{platRoot: "plat-root@example.org", platSeller: "plat-owner@example.org"} {
		h := sha256.Sum256([]byte(cookie))
		exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email',$2)", h[:], email)
	}
	exec("SELECT tezroq.add_platform_admin('Plat-Root@example.org')")

	// The API role cannot create an admin or read the platform tables.
	for _, sql := range []string{
		"SELECT tezroq.add_platform_admin('plat-owner@example.org')",
		"SELECT tezroq.remove_platform_admin('plat-root@example.org')",
		"SELECT FROM tezroq.platform_admins",
		"SELECT FROM tezroq.support_access",
	} {
		if _, err := p.Exec(ctx, sql); !denied(err) {
			t.Fatalf("%s: want permission denied, got %v", sql, err)
		}
	}
	open := func(actor, shop string) error {
		return asActor(ctx, p, actor, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, "SELECT * FROM tezroq.open_support($1)", shop)
			return err
		})
	}
	if err := open(platOwner, platOther); !denied(err) {
		t.Fatalf("a seller opened support access: %v", err)
	}

	router := chi.NewRouter()
	stores := store.Handler{DB: p, Origin: platOrigin, Platform: "/platform/"}
	stores.Register(router)
	operator.Register(router, stores, "/admin/", &bot.Service{})
	call := func(cookie, method, path, body string, want int) map[string]any {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Origin", platOrigin)
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: cookie})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, want, w.Body)
		}
		out := map[string]any{}
		json.Unmarshal(w.Body.Bytes(), &out)
		return out
	}
	pick := func(shop string, want int) {
		t.Helper()
		call(platRoot, "POST", "/api/v1/session/store", `{"organization_id":"`+platOrg+`","store_id":"`+shop+`"}`, want)
	}
	// A platform admin without open access sees no more than a stranger.
	pick(platShop, 404)
	if err := open(platStaff, platShop); err != nil {
		t.Fatal(err)
	}
	pick(platShop, 200)
	pick(platOther, 404)
	call(platRoot, "PATCH", "/api/v1/store", `{"name":"Plat renamed"}`, 200)
	if members := call(platRoot, "GET", "/api/v1/staff", "", 200)["members"].([]any); len(members) != 1 {
		t.Fatalf("support access changed the staff list: %v", members)
	}
	err = asActor(ctx, p, platStaff, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, platStaff, platOrg, platShop); err != nil {
			return err
		}
		m, err := access.Load(ctx, tx, platOrg, platShop, platStaff)
		if err == nil && (!m.Support || m.Role != "owner" || !m.Can(access.OrderRefund, access.Target{BranchID: platBranch})) {
			t.Errorf("support member %+v", m)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	var renamed, opened bool
	if err := admin.QueryRow(ctx, `SELECT
 EXISTS(SELECT FROM tezroq.audit_log WHERE store_id=$1 AND actor_id=$2 AND resource='stores' AND diff->'name'->>'after'='Plat renamed'),
 EXISTS(SELECT FROM tezroq.audit_log WHERE store_id=$1 AND actor_id=$2 AND resource='support_access' AND action='INSERT')`,
		platShop, platStaff).Scan(&renamed, &opened); err != nil || !renamed || !opened {
		t.Fatalf("audit renamed=%v opened=%v: %v", renamed, opened, err)
	}

	// Access to another store, the end of the hour, an exit and a revoked admin each close it at once.
	if err := open(platStaff, platOther); err != nil {
		t.Fatal(err)
	}
	call(platRoot, "GET", "/api/v1/store", "", 409)
	for name, end := range map[string]func(){
		"expired": func() {
			exec("UPDATE tezroq.support_access SET opened_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE closed_at IS NULL")
		},
		"closed": func() {
			if err := asActor(ctx, p, platStaff, func(tx pgx.Tx) error {
				_, err := tx.Exec(ctx, "SELECT tezroq.close_support()")
				return err
			}); err != nil {
				t.Fatal(err)
			}
		},
		"revoked": func() { exec("SELECT tezroq.remove_platform_admin('plat-root@example.org')") },
	} {
		exec("SELECT tezroq.add_platform_admin('plat-root@example.org')")
		if err := open(platStaff, platShop); err != nil {
			t.Fatal(name, err)
		}
		call(platRoot, "GET", "/api/v1/store", "", 200)
		end()
		if got := call(platRoot, "GET", "/api/v1/store", "", 409)["error"].(map[string]any)["code"]; got != "STORE_NOT_SELECTED" {
			t.Fatalf("%s: %v", name, got)
		}
	}
	exec("SELECT tezroq.add_platform_admin('plat-root@example.org')")
	call(platSeller, "POST", "/api/v1/session/store", `{"organization_id":"`+platOrg+`","store_id":"`+platShop+`"}`, 200)

	const base = "/api/v1/platform/"
	target := base + "stores/" + platShop
	for _, route := range [][2]string{
		{"GET", base + "overview?period=30d"}, {"GET", base + "stores"}, {"GET", target}, {"PATCH", target + "/limits"},
		{"POST", target + "/suspend"}, {"POST", target + "/resume"}, {"POST", target + "/access"}, {"DELETE", base + "access"},
	} {
		call(platSeller, route[0], route[1], "{}", 404)
	}
	for _, sql := range []string{
		"SELECT tezroq.platform_overview(30)", "SELECT tezroq.platform_stores('','','name',NULL,10)",
		"SELECT tezroq.platform_store('" + platShop + "')", "SELECT tezroq.platform_change('" + platShop + "','{}')",
	} {
		if err := asActor(ctx, p, platOwner, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, sql)
			return err
		}); !denied(err) {
			t.Fatalf("%s for a seller: %v", sql, err)
		}
	}
	if _, err := p.Exec(ctx, "SELECT FROM tezroq.platform_store_rows"); !denied(err) {
		t.Fatalf("the API reads all stores: %v", err)
	}

	exec(`INSERT INTO tezroq.store_days SELECT $1,$2,(now() AT TIME ZONE 'Asia/Tashkent')::date-back,'UZS',amount,amount,0,1
 FROM (VALUES (0,1000),(40,400)) v(back,amount)`, platOrg, platShop)
	overview := call(platRoot, "GET", base+"overview?period=30d", "", 200)
	total := overview["totals"].([]any)[0].(map[string]any)
	if total["sales_minor"] != "1000" || total["previous_sales_minor"] != "400" || total["orders"] != 1.0 {
		t.Fatalf("overview %v", overview)
	}
	call(platRoot, "GET", base+"overview?period=year", "", 422)

	// Pages of one store each return both stores, in order.
	cursor, found := "", []string{}
	for range 3 {
		page := call(platRoot, "GET", base+"stores?q=PLAT-&sort=sales&limit=1"+cursor, "", 200)
		for _, item := range page["items"].([]any) {
			found = append(found, item.(map[string]any)["slug"].(string))
		}
		next, ok := page["next_cursor"].(string)
		if !ok {
			break
		}
		cursor = "&cursor=" + next
	}
	if strings.Join(found, ",") != "plat-one,plat-two" {
		t.Fatalf("store pages %v", found)
	}
	call(platRoot, "GET", base+"stores/"+platBranch, "", 404)
	call(platRoot, "GET", base+"stores/bad", "", 404)

	call(platRoot, "PATCH", target+"/limits", `{"product_limit":5}`, 422)
	call(platRoot, "PATCH", target+"/limits", `{"product_limit":-1,"monthly_product_limit":null}`, 422)
	if got := call(platRoot, "PATCH", target+"/limits", `{"product_limit":5,"monthly_product_limit":null}`, 200); got["product_limit"] != 5.0 || got["monthly_product_limit"] != nil {
		t.Fatalf("limits %v", got)
	}

	// A suspension stops the seller, but not a platform admin with open access.
	const rename = `{"name":"Plat again"}`
	call(platRoot, "POST", target+"/suspend", `{"reason":" "}`, 422)
	call(platRoot, "POST", target+"/suspend", `{"reason":"Tarif to‘lanmagan"}`, 200)
	if got := call(platSeller, "PATCH", "/api/v1/store", rename, 403)["error"].(map[string]any)["code"]; got != "STORE_SUSPENDED" {
		t.Fatal(got)
	}
	call(platSeller, "GET", "/api/v1/store", "", 200)
	if out := call(platSeller, "GET", "/api/v1/stores", "", 200); !strings.Contains(fmt.Sprint(out), "Tarif to‘lanmagan") || out["platform_path"] != nil {
		t.Fatalf("seller stores %v", out)
	}
	granted := call(platRoot, "POST", target+"/access", "", 200)
	if granted["admin_path"] != "/admin/" || granted["until"] == nil {
		t.Fatalf("access %v", granted)
	}
	call(platRoot, "PATCH", "/api/v1/store", rename, 200)
	out := call(platRoot, "GET", "/api/v1/stores", "", 200)
	opens := out["stores"].([]any)
	if len(opens) != 1 || opens[0].(map[string]any)["support_until"] == nil || opens[0].(map[string]any)["active"] != true || out["platform_path"] != "/platform/" {
		t.Fatalf("admin stores %v", out)
	}
	call(platRoot, "DELETE", base+"access", "", 200)
	call(platRoot, "DELETE", base+"access", "", 200)
	call(platRoot, "GET", "/api/v1/store", "", 409)
	call(platSeller, "POST", "/api/v1/session/store", `{"organization_id":"`+platOrg+`","store_id":"`+platOther+`"}`, 200)
	call(platSeller, "PATCH", "/api/v1/store", `{"name":"Plat two"}`, 200)
	call(platSeller, "POST", "/api/v1/session/store", `{"organization_id":"`+platOrg+`","store_id":"`+platShop+`"}`, 200)
	call(platRoot, "POST", target+"/resume", "", 200)
	call(platSeller, "PATCH", "/api/v1/store", rename, 200)
	var limited, suspended bool
	if err := admin.QueryRow(ctx, `SELECT
 EXISTS(SELECT FROM tezroq.audit_log WHERE store_id=$1 AND actor_id=$2 AND diff->'product_limit' @> '{"before":null,"after":5}'),
 EXISTS(SELECT FROM tezroq.audit_log WHERE store_id=$1 AND actor_id=$2 AND diff->'suspended_reason'->>'before'='Tarif to‘lanmagan')`,
		platShop, platStaff).Scan(&limited, &suspended); err != nil || !limited || !suspended {
		t.Fatalf("audit limits=%v suspension=%v: %v", limited, suspended, err)
	}
}
