package database

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	urlpkg "net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
	"github.com/pressly/goose/v3"
)

const (
	planOrgA   = "00000000-1740-4000-8000-000000000001"
	planShopA  = "00000000-1740-4000-8000-000000000002"
	planOrgB   = "00000000-1740-4000-8000-000000000003"
	planShopB  = "00000000-1740-4000-8000-000000000004"
	planOwnerA = "00000000-1740-4000-8000-000000000005"
	planOwnerB = "00000000-1740-4000-8000-000000000006"
	planStaffA = "00000000-1740-4000-8000-000000000007"
)

// planDatabase returns an empty database, its migrations and a superuser pool.
func planDatabase(t *testing.T) (*goose.Provider, *pgxpool.Pool, func(string) *pgxpool.Pool) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL for a disposable PostgreSQL cluster")
	}
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal("cannot connect to test cluster")
	}
	name := fmt.Sprintf("plans_%d", time.Now().UnixNano())
	if _, err = admin.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := admin.Exec(context.Background(), "DROP DATABASE "+name+" WITH (FORCE)"); err != nil {
			t.Error(err)
		}
		admin.Close(context.Background())
	})
	u, err := urlpkg.Parse(dsn)
	if err != nil {
		t.Fatal("invalid test URL")
	}
	u.Path = "/" + name
	open := func(role string) *pgxpool.Pool {
		t.Helper()
		target := *u
		target.User = urlpkg.User(role)
		pool, err := pgxpool.New(ctx, target.String())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(pool.Close)
		return pool
	}
	db := stdlib.OpenDBFromPool(open(Migrator))
	t.Cleanup(func() { db.Close() })
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, db, files)
	if err != nil {
		t.Fatal(err)
	}
	return provider, open("postgres"), open
}

func planFixture(t *testing.T, super *pgxpool.Pool) {
	t.Helper()
	for _, sql := range []string{
		`INSERT INTO tezroq.organizations(id,name) VALUES('` + planOrgA + `','A'),('` + planOrgB + `','B')`,
		`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES('` + planOrgA + `','` + planShopA + `','A','plan-a'),('` + planOrgB + `','` + planShopB + `','B','plan-b')`,
		`INSERT INTO tezroq.users(id,email) VALUES('` + planOwnerA + `','plan-a@example.org'),('` + planOwnerB + `','plan-b@example.org'),('` + planStaffA + `','plan-staff@example.org')`,
		`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES('` + planOrgA + `','` + planShopA + `','` + planOwnerA + `','owner'),
 ('` + planOrgA + `','` + planShopA + `','` + planStaffA + `','admin'),('` + planOrgB + `','` + planShopB + `','` + planOwnerB + `','owner')`,
	} {
		if _, err := super.Exec(t.Context(), sql); err != nil {
			t.Fatal(err)
		}
	}
}

func planCount(t *testing.T, pool *pgxpool.Pool, want int, sql string, args ...any) {
	t.Helper()
	var n int
	if err := pool.QueryRow(t.Context(), sql, args...).Scan(&n); err != nil || n != want {
		t.Fatalf("got %d want %d: %v\n%s", n, want, err, sql)
	}
}

// planRefused expects a PostgreSQL error with this SQLSTATE and constraint.
func planRefused(t *testing.T, err error, code, constraint string) {
	t.Helper()
	var pg *pgconn.PgError
	if !errors.As(err, &pg) || pg.Code != code || constraint != "" && pg.ConstraintName != constraint {
		t.Fatalf("want %s %s, got %v", code, constraint, err)
	}
}

const addGrant = `INSERT INTO tezroq.store_plan_grants(organization_id,store_id,plan_code,plan_version,starts_at,ends_at,source,reason,actor_id)
 VALUES($1,$2,$3,$4,now()+$5::interval,now()+$6::interval,'operator','Test grant',$7)`

func TestPlanUpgrade(t *testing.T) {
	provider, super, open := planDatabase(t)
	ctx := t.Context()
	if _, err := provider.UpTo(ctx, 105); err != nil {
		t.Fatal(err)
	}
	planFixture(t, super)
	if _, err := super.Exec(ctx, "UPDATE tezroq.stores SET product_limit=7,monthly_product_limit=3 WHERE id=$1", planShopA); err != nil {
		t.Fatal(err)
	}
	up := func() {
		t.Helper()
		if _, err := provider.UpTo(ctx, 106); err != nil {
			t.Fatal(err)
		}
	}
	up()
	// The upgrade alone changes nothing for an older store.
	planCount(t, super, 0, "SELECT count(*) FROM tezroq.store_plan_grants")
	planCount(t, super, 0, "SELECT count(*) FROM tezroq.plan_rollout")
	planCount(t, super, 1, "SELECT count(*) FROM tezroq.stores WHERE id=$1 AND product_limit=7 AND monthly_product_limit=3", planShopA)

	migrator := open(Migrator)
	planCount(t, migrator, 2, "SELECT count(*) FROM tezroq.backfill_free_plans()")
	planCount(t, super, 0, "SELECT count(*) FROM tezroq.store_plan_grants")
	const runs = 4
	added := make(chan int, runs)
	failed := make(chan error, runs)
	for range runs {
		go func() {
			var n int
			// The migration role has two connections, so these sessions only take the role.
			err := pgx.BeginFunc(ctx, super, func(tx pgx.Tx) error {
				if _, err := tx.Exec(ctx, "SET LOCAL ROLE tezroq_migrate"); err != nil {
					return err
				}
				return tx.QueryRow(ctx, "SELECT count(*) FROM tezroq.backfill_free_plans(true)").Scan(&n)
			})
			failed <- err
			added <- n
		}()
	}
	total := 0
	for range runs {
		if err := <-failed; err != nil {
			t.Error(err)
		}
		total += <-added
	}
	if total != 2 {
		t.Fatalf("parallel backfills added %d grants", total)
	}
	planCount(t, super, 2, "SELECT count(*) FROM tezroq.store_plan_grants WHERE plan_code='free' AND source='backfill' AND ends_at IS NULL")
	planCount(t, migrator, 0, "SELECT count(*) FROM tezroq.backfill_free_plans()")
	planCount(t, migrator, 0, "SELECT count(*) FROM tezroq.backfill_free_plans(true)")

	// A rollback works until an operator decision exists.
	if _, err := provider.DownTo(ctx, 105); err != nil {
		t.Fatal(err)
	}
	planCount(t, super, 0, "SELECT count(*) FROM pg_extension WHERE extname='btree_gist'")
	planCount(t, super, 2, "SELECT count(*) FROM tezroq.stores")
	up()
	if _, err := super.Exec(ctx, addGrant, planOrgA, planShopA, "start", 1, "0", "30 days", planOwnerB); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 105); err == nil || !strings.Contains(err.Error(), "store plan history exists") {
		t.Fatalf("rollback lost a grant: %v", err)
	}
	planCount(t, super, 1, "SELECT count(*) FROM tezroq.store_plan_grants WHERE source='operator'")
}

// All plan migrations go down and up again without a change of the schema.
func TestPlanMigrationCycle(t *testing.T) {
	provider, super, open := planDatabase(t)
	ctx := t.Context()
	schema := func() string {
		t.Helper()
		var sum string
		if err := super.QueryRow(ctx, `SELECT md5(concat_ws('/',
 (SELECT string_agg(table_name||column_name||data_type||is_nullable||coalesce(column_default,''),',' ORDER BY table_name,column_name) FROM information_schema.columns WHERE table_schema='tezroq'),
 (SELECT string_agg(conrelid::regclass||conname||pg_get_constraintdef(oid),',' ORDER BY conrelid::regclass::text,conname) FROM pg_constraint WHERE connamespace='tezroq'::regnamespace),
 (SELECT string_agg(indexdef,',' ORDER BY indexname) FROM pg_indexes WHERE schemaname='tezroq'),
 (SELECT string_agg(p::text,',' ORDER BY p::text) FROM pg_policies p),
 (SELECT string_agg(tgrelid::regclass||pg_get_triggerdef(oid),',' ORDER BY tgrelid::regclass::text,tgname) FROM pg_trigger WHERE NOT tgisinternal),
 (SELECT string_agg(pg_get_functiondef(oid)||coalesce(array_to_string(ARRAY(SELECT a::text FROM unnest(proacl) a ORDER BY 1),','),''),',' ORDER BY proname,pg_get_function_identity_arguments(oid)) FROM pg_proc WHERE pronamespace='tezroq'::regnamespace)))`).Scan(&sum); err != nil {
			t.Fatal(err)
		}
		return sum
	}
	if _, err := provider.UpTo(ctx, 105); err != nil {
		t.Fatal(err)
	}
	planFixture(t, super)
	before := schema()
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
	after := schema()
	planCount(t, open(Migrator), 2, "SELECT count(*) FROM tezroq.backfill_free_plans(true)")
	if _, err := provider.DownTo(ctx, 105); err != nil {
		t.Fatal(err)
	}
	if schema() != before {
		t.Error("the rollback left a change of the schema")
	}
	planCount(t, super, 2, "SELECT count(*) FROM tezroq.stores")
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
	if schema() != after {
		t.Error("the second upgrade made another schema")
	}
}

func TestPlanModel(t *testing.T) {
	provider, super, open := planDatabase(t)
	ctx := t.Context()
	// The signup runs the current code, so it needs the current schema.
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
	planFixture(t, super)
	api, worker := open(API), open(Worker)

	t.Run("matrix", func(t *testing.T) {
		for plan, want := range map[string]string{
			"free":  "0|categories=10 import_job_rows=20 import_rows=20 orders=20 product_images=4 products=50 skus=200 staff=0 storage_bytes=209715200",
			"start": "7900000|categories=50 import_job_rows=100 import_rows=500 orders=500 product_images=8 products=500 skus=2000 staff=2 storage_bytes=2147483648",
			"pro":   "14900000|categories=200 import_job_rows=100 import_rows=2000 orders=2000 product_images=12 products=2000 skus=10000 staff=5 storage_bytes=10737418240",
		} {
			var got string
			if err := api.QueryRow(ctx, `SELECT v.price_minor||'|'||string_agg(e.metric||'='||e.amount,' ' ORDER BY e.metric)
 FROM tezroq.plan_versions v JOIN tezroq.plan_entitlements e ON (e.plan_code,e.plan_version)=(v.plan_code,v.version)
 WHERE v.plan_code=$1 AND v.version=1 GROUP BY v.price_minor`, plan).Scan(&got); err != nil || got != want {
				t.Errorf("%s: %s %v", plan, got, err)
			}
		}
	})

	t.Run("signup", func(t *testing.T) {
		const origin = "https://example.org"
		handler := organization.Create(api, origin)
		post := func(session, body string) int {
			req := httptest.NewRequest("POST", "/api/v1/organizations", strings.NewReader(body))
			req.Header.Set("Origin", origin)
			req.AddCookie(&http.Cookie{Name: "__Host-session", Value: session})
			w := httptest.NewRecorder()
			handler(w, req)
			return w.Code
		}
		for i := range 2 {
			sum := sha256.Sum256(fmt.Appendf(nil, "plan-session-%d", i))
			if _, err := super.Exec(ctx, "INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES($1,'email','plan-signup@example.org')", sum[:]); err != nil {
				t.Fatal(err)
			}
		}
		if code := post("plan-session-0", `{"name":"Tarif","plan":"pro"}`); code < 400 || code > 499 {
			t.Fatalf("the client selected a plan: %d", code)
		}
		const signup = `FROM tezroq.store_plan_grants g JOIN tezroq.stores s ON s.id=g.store_id WHERE s.name='Tarif'`
		if _, err := super.Exec(ctx, "ALTER TABLE tezroq.memberships ADD CONSTRAINT reject_owner CHECK(false) NOT VALID"); err != nil {
			t.Fatal(err)
		}
		if code := post("plan-session-0", `{"name":"Tarif"}`); code != 500 {
			t.Fatalf("got %d", code)
		}
		planCount(t, super, 0, "SELECT count(*) "+signup)
		if _, err := super.Exec(ctx, "ALTER TABLE tezroq.memberships DROP CONSTRAINT reject_owner"); err != nil {
			t.Fatal(err)
		}
		codes := make(chan int, 8)
		for i := range cap(codes) {
			go func() { codes <- post(fmt.Sprintf("plan-session-%d", i%2), `{"name":"Tarif"}`) }()
		}
		created := 0
		for range cap(codes) {
			switch code := <-codes; code {
			case 201:
				created++
			case 200:
			default:
				t.Errorf("got %d", code)
			}
		}
		if created != 1 {
			t.Fatalf("created %d stores", created)
		}
		planCount(t, super, 1, "SELECT count(*) "+signup)
		planCount(t, super, 1, "SELECT count(*) "+signup+" AND plan_code='free' AND plan_version=1 AND source='signup' AND ends_at IS NULL")
	})

	// as runs one statement as a runtime role in a tenant context.
	as := func(pool *pgxpool.Pool, org, shop, actor, sql string, args ...any) (int64, error) {
		var n int64
		err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			if org != "" {
				if err := tenant.Scope(ctx, tx, org, shop); err != nil {
					return err
				}
			}
			if err := tenant.Actor(ctx, tx, actor); err != nil {
				return err
			}
			tag, err := tx.Exec(ctx, sql, args...)
			n = tag.RowsAffected()
			return err
		})
		return n, err
	}
	sees := func(pool *pgxpool.Pool, org, shop, actor string, want int64, sql string) {
		t.Helper()
		if n, err := as(pool, org, shop, actor, sql); err != nil || n != want {
			t.Fatalf("got %d rows want %d: %v\n%s", n, want, err, sql)
		}
	}
	const request = `INSERT INTO tezroq.plan_requests(organization_id,store_id,plan_code,plan_version,requester_id,contact_kind,contact,note,consent_version,request_key,request_digest)
 VALUES($1,$2,'pro',1,$3,'phone','+998-secret-contact','secret note','v1',$4,sha256('x'))`

	t.Run("tenant", func(t *testing.T) {
		if _, err := super.Exec(ctx, `INSERT INTO tezroq.plan_usage(organization_id,store_id,metric,period) VALUES($1,$2,'products','2026-12-01'),($3,$4,'products','2026-12-01')`, planOrgA, planShopA, planOrgB, planShopB); err != nil {
			t.Fatal(err)
		}
		for _, pool := range []*pgxpool.Pool{api, worker} {
			for _, sql := range []string{"SELECT store_id FROM tezroq.store_plan_grants", "SELECT store_id FROM tezroq.plan_usage"} {
				sees(pool, "", "", planOwnerA, 0, sql)
				sees(pool, planOrgA, planShopA, planOwnerA, 1, sql)
				sees(pool, planOrgA, planShopA, planOwnerA, 0, sql+" WHERE store_id='"+planShopB+"'")
				sees(pool, planOrgA, planShopB, planOwnerA, 0, sql)
			}
			for _, sql := range []string{
				"INSERT INTO tezroq.store_plan_grants(organization_id,store_id,plan_code,plan_version,source,reason) VALUES('" + planOrgA + "','" + planShopA + "','free',1,'signup','x')",
				"UPDATE tezroq.store_plan_grants SET ends_at=now()",
				"DELETE FROM tezroq.store_plan_grants",
				"SELECT reason FROM tezroq.store_plan_grants",
				"UPDATE tezroq.plan_usage SET grace_at=NULL",
				"INSERT INTO tezroq.plan_overrides(organization_id,store_id,metric,amount,ends_at,reason,actor_id) VALUES('" + planOrgA + "','" + planShopA + "','orders',9,now(),'x','" + planOwnerA + "')",
				"UPDATE tezroq.plan_versions SET price_minor=0",
				"UPDATE tezroq.plan_entitlements SET amount=9",
				"INSERT INTO tezroq.plan_rollout(metric,mode) VALUES('orders','off')",
				"SELECT * FROM tezroq.plan_usage_events",
				"SELECT * FROM tezroq.backfill_free_plans(true)",
			} {
				_, err := as(pool, planOrgA, planShopA, planOwnerA, sql)
				planRefused(t, err, "42501", "")
			}
		}
	})

	t.Run("requests", func(t *testing.T) {
		send := func(org, shop, actor, requester, key string) error {
			_, err := as(api, org, shop, actor, request, org, shop, requester, key)
			return err
		}
		planRefused(t, send(planOrgA, planShopA, planStaffA, planStaffA, "staff"), "42501", "")
		planRefused(t, send(planOrgA, planShopA, planOwnerB, planOwnerB, "other"), "42501", "")
		planRefused(t, send(planOrgA, planShopA, planOwnerA, planOwnerB, "forged"), "42501", "")
		_, err := as(api, planOrgA, planShopA, planOwnerA, request, planOrgB, planShopB, planOwnerA, "tenant")
		planRefused(t, err, "42501", "")
		// Support access of a platform admin is not a membership.
		if _, err := super.Exec(ctx, "INSERT INTO tezroq.platform_admins(user_id) VALUES($1)", planOwnerB); err != nil {
			t.Fatal(err)
		}
		if _, err := super.Exec(ctx, "INSERT INTO tezroq.support_access(organization_id,store_id,user_id) VALUES($1,$2,$3)", planOrgA, planShopA, planOwnerB); err != nil {
			t.Fatal(err)
		}
		planRefused(t, send(planOrgA, planShopA, planOwnerB, planOwnerB, "support"), "42501", "")

		results := make(chan error, 6)
		for i := range cap(results) {
			go func() { results <- send(planOrgA, planShopA, planOwnerA, planOwnerA, fmt.Sprint("key", i)) }()
		}
		sent := 0
		for range cap(results) {
			if err := <-results; err == nil {
				sent++
			} else {
				planRefused(t, err, "23P01", "")
			}
		}
		if sent != 1 {
			t.Fatalf("%d open requests", sent)
		}
		const read = "SELECT contact FROM tezroq.plan_requests"
		sees(api, planOrgA, planShopA, planOwnerA, 1, read)
		sees(api, planOrgA, planShopA, planStaffA, 0, read)
		sees(api, planOrgA, planShopA, planOwnerB, 0, read)
		sees(api, planOrgB, planShopB, planOwnerB, 0, read)
		_, err = as(worker, planOrgA, planShopA, planOwnerA, read)
		planRefused(t, err, "42501", "")
		_, err = as(api, planOrgA, planShopA, planOwnerA, "UPDATE tezroq.plan_requests SET status='activated',closed_at=now()")
		planRefused(t, err, "42501", "")
		planCount(t, super, 1, "SELECT count(*) FROM tezroq.audit_log WHERE resource='plan_requests' AND diff->'status'->>'after'='submitted'")
		planCount(t, super, 0, "SELECT count(*) FROM tezroq.audit_log WHERE diff::text LIKE '%secret%'")
		// The request changes no plan.
		planCount(t, super, 1, "SELECT count(*) FROM tezroq.store_plan_grants WHERE store_id=$1", planShopA)
		_, err = super.Exec(ctx, "UPDATE tezroq.plan_requests SET contact=NULL")
		planRefused(t, err, "23514", "plan_request_status")
		_, err = super.Exec(ctx, "UPDATE tezroq.plan_requests SET status='rejected',closed_at=now(),decided_by=$1,version=version+1", planOwnerB)
		planRefused(t, err, "23514", "")
		if _, err = super.Exec(ctx, "UPDATE tezroq.plan_requests SET status='cancelled',closed_at=now(),version=version+1"); err != nil {
			t.Fatal(err)
		}
		_, err = super.Exec(ctx, "UPDATE tezroq.plan_requests SET status='contacting',closed_at=NULL,decided_by=$1,version=version+1", planOwnerB)
		planRefused(t, err, "23514", "plan_request_status")
		if _, err = super.Exec(ctx, "UPDATE tezroq.plan_requests SET contact=NULL,note=NULL"); err != nil {
			t.Fatal(err)
		}
		_, err = as(api, planOrgA, planShopA, planOwnerA, "SELECT reason FROM tezroq.plan_requests")
		planRefused(t, err, "42501", "")
		if err = send(planOrgA, planShopA, planOwnerA, planOwnerA, "again"); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("grants", func(t *testing.T) {
		grant := func(plan string, version int, from, to any, actor any) error {
			_, err := super.Exec(ctx, addGrant, planOrgA, planShopA, plan, version, from, to, actor)
			return err
		}
		results := make(chan error, 4)
		for range cap(results) {
			go func() { results <- grant("start", 1, "0", "30 days", planOwnerB) }()
		}
		passed := 0
		for range cap(results) {
			if err := <-results; err == nil {
				passed++
			} else {
				planRefused(t, err, "23P01", "")
			}
		}
		if passed != 1 {
			t.Fatalf("%d paid grants overlap", passed)
		}
		planRefused(t, grant("pro", 1, "29 days", "40 days", planOwnerB), "23P01", "")
		if err := grant("pro", 1, "31 days", "60 days", planOwnerB); err != nil {
			t.Fatal(err)
		}
		planRefused(t, grant("pro", 1, "70 days", nil, planOwnerB), "23514", "")
		planRefused(t, grant("pro", 1, "70 days", "80 days", nil), "23514", "")
		planRefused(t, grant("pro", 2, "70 days", "80 days", planOwnerB), "23514", "plan_version_unpublished")
		planRefused(t, grant("free", 1, "0", nil, planOwnerB), "23P01", "")
		_, err := super.Exec(ctx, addGrant, planOrgA, planShopB, "pro", 1, "70 days", "80 days", planOwnerB)
		planRefused(t, err, "23503", "")

		const mine = " WHERE store_id='" + planShopA + "' AND plan_code='start'"
		for _, sql := range []string{
			"UPDATE tezroq.store_plan_grants SET plan_code='pro',version=version+1" + mine,
			"UPDATE tezroq.store_plan_grants SET reason='changed',version=version+1" + mine,
			"UPDATE tezroq.store_plan_grants SET ends_at=now()+interval '9 days'" + mine,
			"DELETE FROM tezroq.store_plan_grants" + mine,
		} {
			_, err := super.Exec(ctx, sql)
			planRefused(t, err, "23514", "plan_history")
		}
		tag, err := super.Exec(ctx, "UPDATE tezroq.store_plan_grants SET ends_at=now()+interval '9 days',change_reason='Test',version=version+1"+mine+" AND version=1")
		if err != nil || tag.RowsAffected() != 1 {
			t.Fatal("the end did not change", err)
		}
		tag, err = super.Exec(ctx, "UPDATE tezroq.store_plan_grants SET ends_at=now()+interval '5 days',change_reason='Test',version=version+1"+mine+" AND version=1")
		if err != nil || tag.RowsAffected() != 0 {
			t.Fatal("a stale version changed the grant", err)
		}
		planCount(t, super, 0, "SELECT count(*) FROM tezroq.payments")
	})

	t.Run("versions", func(t *testing.T) {
		exec := func(sql string) error {
			_, err := super.Exec(ctx, sql)
			return err
		}
		for _, sql := range []string{
			"UPDATE tezroq.plan_versions SET price_minor=1 WHERE plan_code='pro'",
			"DELETE FROM tezroq.plan_versions WHERE plan_code='pro'",
			"UPDATE tezroq.plan_entitlements SET amount=1 WHERE plan_code='pro'",
			"DELETE FROM tezroq.plan_entitlements WHERE plan_code='pro'",
			"INSERT INTO tezroq.plan_entitlements(plan_code,plan_version,metric,kind,amount) VALUES('pro',1,'orders','limit',1)",
		} {
			planRefused(t, exec(sql), "23514", "plan_version_published")
		}
		planRefused(t, exec("INSERT INTO tezroq.plan_versions(plan_code,version,price_minor,published_at) VALUES('pro',2,1,now())"), "23514", "plan_version_draft")
		if err := exec("INSERT INTO tezroq.plan_versions(plan_code,version,price_minor) VALUES('pro',2,1)"); err != nil {
			t.Fatal(err)
		}
		if err := exec("INSERT INTO tezroq.plan_entitlements(plan_code,plan_version,metric,kind,amount) VALUES('pro',2,'orders','limit',1)"); err != nil {
			t.Fatal(err)
		}
		planRefused(t, exec("UPDATE tezroq.plan_versions SET published_at=now() WHERE plan_code='pro' AND version=2"), "23514", "plan_version_complete")
		planRefused(t, exec("INSERT INTO tezroq.plan_entitlements(plan_code,plan_version,metric,kind,amount) VALUES('pro',2,'import_job_rows','limit',101)"), "23514", "plan_ceiling")
		planRefused(t, exec("INSERT INTO tezroq.plan_entitlements(plan_code,plan_version,metric,kind,enabled) VALUES('pro',2,'staff','feature',true)"), "23503", "")
		sees(api, planOrgA, planShopA, planOwnerA, 0, "SELECT version FROM tezroq.plan_versions WHERE version=2")
		sees(api, planOrgA, planShopA, planOwnerA, 0, "SELECT metric FROM tezroq.plan_entitlements WHERE plan_version=2")
	})

	t.Run("overrides and usage", func(t *testing.T) {
		override := func(metric string, amount int, end any) error {
			_, err := super.Exec(ctx, `INSERT INTO tezroq.plan_overrides(organization_id,store_id,metric,amount,ends_at,reason,actor_id)
 VALUES($1,$2,$3,$4,now()+$5::interval,'Pilot',$6)`, planOrgA, planShopA, metric, amount, end, planOwnerB)
			return err
		}
		planRefused(t, override("import_job_rows", 101, "1 day"), "23514", "plan_ceiling")
		planRefused(t, override("unknown", 1, "1 day"), "23503", "")
		planRefused(t, override("orders", 30, nil), "23502", "")
		if err := override("orders", 30, "1 day"); err != nil {
			t.Fatal(err)
		}
		planRefused(t, override("orders", 40, "2 days"), "23P01", "")
		sees(api, planOrgA, planShopA, planOwnerA, 1, "SELECT amount FROM tezroq.plan_overrides")
		sees(api, planOrgB, planShopB, planOwnerB, 0, "SELECT amount FROM tezroq.plan_overrides")

		_, err := super.Exec(ctx, "INSERT INTO tezroq.plan_usage(organization_id,store_id,metric,period) VALUES($1,$2,'orders','2027-01-02')", planOrgA, planShopA)
		planRefused(t, err, "23514", "")
		if _, err = super.Exec(ctx, "INSERT INTO tezroq.plan_usage(organization_id,store_id,metric,period) VALUES($1,$2,'orders','2027-01-01')", planOrgA, planShopA); err != nil {
			t.Fatal(err)
		}
		event := func(kind string, delta int, reason, actor any) error {
			_, err := super.Exec(ctx, `INSERT INTO tezroq.plan_usage_events(organization_id,store_id,metric,period,kind,source_id,delta,reason,actor_id)
 VALUES($1,$2,'orders','2027-01-01',$3,$1,$4,$5,$6)`, planOrgA, planShopA, kind, delta, reason, actor)
			return err
		}
		if err = event("count", 1, nil, nil); err != nil {
			t.Fatal(err)
		}
		planRefused(t, event("count", 1, nil, nil), "23505", "")
		planRefused(t, event("reversal", -1, nil, planOwnerB), "23514", "")
		planRefused(t, event("reversal", -1, "Fake orders", nil), "23514", "")
		if err = event("reversal", -1, "Fake orders", planOwnerB); err != nil {
			t.Fatal(err)
		}
	})
}
