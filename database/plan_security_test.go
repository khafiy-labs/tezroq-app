package database

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"log/slog"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

func (w *planWorld) list(sql string, args ...any) []string {
	w.t.Helper()
	rows, err := w.super.Query(w.t.Context(), sql, args...)
	if err != nil {
		w.t.Fatal(err)
	}
	out, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		w.t.Fatal(err)
	}
	return out
}

// The names come from the database, so a new plan table or function that no
// one examined fails here.
func TestPlanRuntimeRoles(t *testing.T) {
	w := newPlanWorld(t)
	w.operators()
	w.expect(201, "", "POST", planPath+"/requests", "owner-a", planBody("pro", 1, "Izoh"), "Idempotency-Key", "k")
	w.expect(201, "", "POST", planPathB+"/requests", "owner-b", planBody("pro", 1, "Izoh"), "Idempotency-Key", "k")
	w.exec("INSERT INTO tezroq.plan_usage(organization_id,store_id,metric,period) VALUES($1,$2,'orders','2026-01-01'),($3,$4,'orders','2026-01-01')", planOrgA, planShopA, planOrgB, planShopB)

	const tables = `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='tezroq' AND c.relkind='r' AND (c.relname LIKE 'plan%' OR c.relname LIKE '%plan_grants')`
	tenants := w.list(tables + ` AND EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='store_id') ORDER BY 1`)
	if want := []string{"plan_notices", "plan_overrides", "plan_requests", "plan_usage", "plan_usage_events", "store_plan_grants"}; !slices.Equal(tenants, want) {
		t.Fatalf("examine the new tables: %v", tenants)
	}
	if open := w.list(tables + " AND NOT (c.relrowsecurity AND c.relforcerowsecurity)"); len(open) != 0 {
		t.Errorf("no forced row security: %v", open)
	}
	// Each reference to a tenant record includes the tenant.
	if loose := w.list(`SELECT conrelid::regclass||' '||conname FROM pg_constraint WHERE contype='f' AND conrelid::regclass::text=ANY($1)
 AND confrelid IN ('tezroq.stores'::regclass,'tezroq.store_plan_grants'::regclass) AND cardinality(conkey)<2`,
		[]string{"tezroq.plan_notices", "tezroq.plan_overrides", "tezroq.plan_requests", "tezroq.plan_usage", "tezroq.plan_usage_events", "tezroq.store_plan_grants"}); len(loose) != 0 {
		t.Errorf("a reference without the tenant: %v", loose)
	}
	for role, pool := range map[string]*pgxpool.Pool{API: w.api, Worker: w.worker} {
		for _, table := range tenants {
			if writes := w.list(`SELECT p FROM unnest(ARRAY['UPDATE','DELETE','TRUNCATE']) p WHERE has_table_privilege($1,'tezroq.'||$2,p)`, role, table); len(writes) != 0 {
				t.Errorf("%s can %v %s", role, writes, table)
			}
			// The rows of another store are invisible in each context of store A.
			tx, err := pool.Begin(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			if _, err := tx.Exec(t.Context(), "SELECT set_config('app.organization_id',$1,true),set_config('app.store_id',$2,true),set_config('app.user_id',$3,true)", planOrgA, planShopA, planOwnerA); err != nil {
				t.Fatal(err)
			}
			var foreign int
			err = tx.QueryRow(t.Context(), "SELECT count(store_id) FROM tezroq."+table+" WHERE store_id<>$1", planShopA).Scan(&foreign)
			if err != nil {
				planRefused(t, err, "42501", "")
			} else if foreign != 0 {
				t.Errorf("%s reads %d foreign rows of %s", role, foreign, table)
			}
			_ = tx.Rollback(t.Context())
		}
	}

	const functions = `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='tezroq' AND p.proname LIKE '%plan%'`
	if public := w.list(functions + " AND EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0)"); len(public) != 0 {
		t.Errorf("each role can call %v", public)
	}
	if loose := w.list(functions + " AND p.prosecdef AND NOT coalesce(p.proconfig,'{}')::text LIKE '%search_path=pg_catalog, pg_temp%'"); len(loose) != 0 {
		t.Errorf("no safe search path: %v", loose)
	}
	// No runtime role reaches a function that gives a plan without a check.
	for _, role := range []string{API, Worker} {
		callable := w.list(functions+" AND has_function_privilege($1,p.oid,'EXECUTE')", role)
		for _, name := range []string{"allow_plan_operator", "backfill_free_plans", "plan_add_grant"} {
			if slices.Contains(callable, name) {
				t.Errorf("%s can call %s", role, name)
			}
		}
		for _, name := range callable {
			if role == Worker && strings.HasPrefix(name, "platform_") {
				t.Errorf("the worker can call %s", name)
			}
		}
	}
}

func TestPlanSupportAccess(t *testing.T) {
	w := newPlanWorld(t)
	w.operators()
	r := w.expect(201, "", "POST", planPath+"/requests", "owner-a", planBody("pro", 1, "Izoh"), "Idempotency-Key", "k")
	// Also a plan operator cannot speak for the owner in an open store.
	w.expect(200, "", "POST", platformPath+"/stores/"+planShopA+"/access", "root", "")
	out := w.expect(200, "", "GET", planPath, "root", "")
	if out["can_request"] != false || out["request"] != nil || out["contacts"] != nil {
		t.Fatal(out)
	}
	w.expect(403, "FORBIDDEN", "GET", planPath+"/requests", "root", "")
	w.expect(403, "FORBIDDEN", "POST", planPath+"/requests", "root", planBody("pro", 1, ""), "Idempotency-Key", "s")
	w.expect(403, "FORBIDDEN", "POST", fmt.Sprintf("%s/requests/%s/cancel", planPath, r["id"]), "root", `{"version":1}`)
	w.count(1, "SELECT count(*) FROM tezroq.plan_requests WHERE status='submitted' AND version=1")
	// The access ends with the session and with its time.
	w.exec("UPDATE tezroq.support_access SET opened_at=now()-interval '2 hours',expires_at=now()-interval '1 hour'")
	if status, out := w.call("GET", planPath, "root", ""); status < 400 {
		t.Fatal(status, out)
	}
	sum := sha256.Sum256([]byte("root"))
	w.exec("DELETE FROM tezroq.sessions WHERE digest=$1", sum[:])
	if status, _ := w.call("POST", operatorPath+"/grants", "root", "{}", "Idempotency-Key", "k"); status != 401 {
		t.Fatal(status)
	}
}

func TestPlanPrivateData(t *testing.T) {
	w := newPlanWorld(t)
	w.operators()
	var log bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&log, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(old)

	const money = `SELECT concat_ws('/',(SELECT count(*) FROM tezroq.payments),(SELECT count(*) FROM tezroq.payment_attempts),(SELECT count(*) FROM tezroq.journal_lines),
 (SELECT count(*) FROM tezroq.disbursements),(SELECT count(*) FROM tezroq.refund_holds))`
	before := w.id(money)
	r := w.expect(201, "", "POST", planPath+"/requests", "owner-a", planBody("pro", 1, "Maxfiy izoh"), "Idempotency-Key", "k")
	path := operatorPath + "/requests/" + r["id"].(string) + "/status"
	w.expect(200, "", "GET", platformPath+"/plan-requests/"+r["id"].(string), "root", "")
	w.expect(200, "", "POST", path, "root", `{"version":1,"status":"contacting"}`)
	grant := fmt.Sprintf(`{"plan_code":"pro","plan_version":1,"ends_at":%q,"reason":"Shartnoma","confirm":true,"request":{"id":%q,"version":2}}`, planTime(30*day), r["id"])
	w.expect(200, "", "POST", operatorPath+"/grants", "root", grant, "Idempotency-Key", "g")
	// A grant is no payment and no revenue.
	if after := w.id(money); after != before {
		t.Errorf("a grant changed the money: %s, then %s", before, after)
	}
	// A failure answers without the cause, and its log has no contact.
	w.exec("ALTER TABLE tezroq.plan_requests RENAME COLUMN note TO note_broken")
	status, out := w.call("POST", planPathB+"/requests", "owner-b", planBody("pro", 1, "Maxfiy izoh"), "Idempotency-Key", "k")
	w.exec("ALTER TABLE tezroq.plan_requests RENAME COLUMN note_broken TO note")
	if status != 500 || strings.Contains(fmt.Sprint(out), "note") {
		t.Fatal(status, out)
	}
	for _, word := range []string{"901234567", "Maxfiy"} {
		if strings.Contains(log.String(), word) {
			t.Errorf("the log has %s", word)
		}
		for _, table := range []string{"outbox", "audit_log", "plan_notices"} {
			w.count(0, "SELECT count(*) FROM tezroq."+table+" x WHERE to_jsonb(x)::text LIKE '%'||$1||'%'", word)
		}
	}
}

func TestPlanOldSales(t *testing.T) {
	w := newPlanShop(t)
	// The limits of Free are full, and the paid plan ended.
	w.placed(25, w.thisMonth())
	w.paid("pro", "-60 days", "-5 days", true)
	w.goods(55, w.category(planOrgA, planShopA, "Many"))
	for _, metric := range w.list("SELECT code FROM tezroq.plan_metrics WHERE kind='limit'") {
		w.mode(metric, "enforce")
	}
	buyer := w.buyer("8101")
	if status, out := w.shop(buyer, planCheckout, "new", w.basket(buyer)); status != 409 || planCode(out) != "ORDER_UNAVAILABLE" {
		t.Fatal(status, out)
	}
	for _, path := range []string{"plan", "orders", "effective-config"} {
		w.expect(200, "", "GET", quotaRoot+path, "owner-a", "")
	}
	job := w.expect(202, "", "POST", quotaRoot+"exports?day=2026-12-01", "owner-a", "")
	w.expect(200, "", "GET", quotaRoot+"jobs/"+job["id"].(string), "owner-a", "")
	w.count(56, "SELECT count(*) FROM tezroq.products WHERE store_id=$1", planShopA)

	// Neither a button nor a text of Telegram changes a plan.
	state := `SELECT concat_ws('/',(SELECT count(*) FROM tezroq.plan_requests),(SELECT count(*) FROM tezroq.store_plan_grants),(SELECT count(*) FROM tezroq.plan_overrides),(SELECT count(*) FROM tezroq.outbox))`
	before := w.id(state)
	w.router.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(w.api, "42", "fixture", nil, nil))
	hook := func(secret, body string) int {
		req := httptest.NewRequest("POST", "/api/v1/webhooks/telegram/42", strings.NewReader(body))
		req.Header.Set("X-Telegram-Bot-Api-Secret-Token", secret)
		rec := httptest.NewRecorder()
		w.router.ServeHTTP(rec, req)
		return rec.Code
	}
	const button = `{"update_id":%d,"callback_query":{"id":"cb","from":{"id":8101},"data":%q}}`
	for i, data := range []string{"plan:pro", "plan_grant:" + planShopA, "process:" + planShopA + ":1"} {
		if code := hook("wrong", fmt.Sprintf(button, 10+i, data)); code != 401 {
			t.Fatal(code)
		}
		if code := hook("fixture", fmt.Sprintf(button, 20+i, data)); code != 200 {
			t.Fatal(data, code)
		}
	}
	if code := hook("fixture", `{"update_id":30,"message":{"text":"/plan pro","chat":{"id":8101,"type":"private"},"from":{"id":8101}}}`); code != 200 {
		t.Fatal(code)
	}
	if after := w.id(state); after != before {
		t.Fatal(before, after)
	}
}

// A creation that waits uses the plan that is in force after its wait.
func TestPlanChangeRace(t *testing.T) {
	w := newPlanWorld(t)
	category := w.category(planOrgA, planShopA, "Main")
	w.goods(50, category)
	w.mode("products", "enforce")
	during := func(sku string, change func()) (int, map[string]any) {
		t.Helper()
		first, err := w.api.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = first.Rollback(context.WithoutCancel(t.Context())) }()
		if err := tenant.Scope(t.Context(), first, planOrgA, planShopA); err != nil {
			t.Fatal(err)
		}
		// This creation holds the lock of the limit. Its own answer has no effect here.
		var refused *plan.Refusal
		if err := plan.Authorize(t.Context(), first, planOrgA, planShopA, plan.Check{Action: plan.AddProduct, Member: planOwner}); err != nil && !errors.As(err, &refused) {
			t.Fatal(err)
		}
		type answer struct {
			status int
			out    map[string]any
		}
		done := make(chan answer, 1)
		go func() {
			status, out := w.call("POST", quotaRoot+"products", "owner-a", fmt.Sprintf(`{"category":%q,"name":"Product","unit":"dona","sku":%q}`, category, sku))
			done <- answer{status, out}
		}()
		for i := 0; ; i++ {
			if waiting := w.list("SELECT 'x' FROM pg_locks l JOIN pg_database d ON d.oid=l.database WHERE d.datname=current_database() AND l.locktype='advisory' AND NOT l.granted"); len(waiting) == 1 {
				break
			}
			if i == 200 {
				t.Fatal("the second creation does not wait")
			}
			time.Sleep(25 * time.Millisecond)
		}
		change()
		if err := first.Rollback(t.Context()); err != nil {
			t.Fatal(err)
		}
		a := <-done
		return a.status, a.out
	}
	// A new grant waits for the creation, because its key refers to the store. A
	// changed end does not wait.
	w.paid("start", "-2 days", "-1 day", false)
	end := func(at string) func() {
		return func() {
			w.exec("UPDATE tezroq.store_plan_grants SET ends_at=now()+$1::interval,change_reason='Test',version=version+1 WHERE plan_code='start'", at)
		}
	}
	if status, out := during("RACE-1", end("1 day")); status != 201 {
		t.Fatal(status, out)
	}
	status, out := during("RACE-2", end("-1 second"))
	if status != 409 {
		t.Fatal(status, out)
	}
	quotaDetail(t, out, "products", 51, 50, "archive_product")
	w.count(51, "SELECT count(*) FROM tezroq.products WHERE store_id=$1", planShopA)
}

// No plan and no override gives more rows for one file than the security limit.
func TestPlanSecurityLimit(t *testing.T) {
	w := newPlanWorld(t)
	w.operators()
	w.paid("pro", "-1 day", "1 day", true)
	category := w.category(planOrgA, planShopA, "Main")
	body := fmt.Sprintf(`{"metric":"import_job_rows","amount":101,"ends_at":%q,"reason":"x","confirm":true}`, planTime(day))
	w.expect(422, "INVALID_FIELD", "POST", operatorPath+"/overrides", "root", body, "Idempotency-Key", "o")
	rows := func(n int) string {
		var b strings.Builder
		b.WriteString(importHeader)
		for i := range n {
			fmt.Fprintf(&b, "\nbig,Imported,dona,big-%d,,1000,,Size,%d,,", i, i)
		}
		return b.String()
	}
	for _, mode := range []string{"off", "shadow", "enforce"} {
		for _, metric := range []string{"import_job_rows", "import_rows"} {
			w.mode(metric, mode)
		}
		q := url.Values{"mode": {"create"}, "format": {"csv"}, "category": {category}}
		if status, out := w.call("POST", quotaRoot+"catalog-import/preview?"+q.Encode(), "owner-a", rows(101)); status != 200 || out["token"] != nil || len(out["issues"].([]any)) != 1 || len(out["rows"].([]any)) != 0 {
			t.Errorf("%s: %d %v", mode, status, out)
		}
	}
	// The table refuses the amount too, without the check of the API.
	_, err := w.super.Exec(t.Context(), `INSERT INTO tezroq.plan_overrides(organization_id,store_id,metric,amount,ends_at,reason,actor_id)
 VALUES($1,$2,'products',10001,now()+interval '1 day','Test',$3)`, planOrgA, planShopA, planOwnerB)
	planRefused(t, err, "23514", "")
}
