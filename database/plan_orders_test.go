package database

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/modules/quote"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

const (
	planBranch    = "00000000-1740-4000-8000-000000000008"
	planWarehouse = "00000000-1740-4000-8000-000000000009"
	planCheckout  = "/api/v1/shop/plan-a/checkout"
)

// planShop opens store A for orders of one product.
type planShop struct {
	*planWorld
	variant string
}

func newPlanShop(t *testing.T) *planShop {
	w := newPlanWorld(t)
	stores := store.Handler{DB: w.api, Origin: origin, Media: w.media}
	service := login.Service{DB: w.api, Origin: origin, Buyer: func(raw string, now time.Time) (login.Account, []byte) {
		return integrations.Telegram("1:test", raw, now)
	}}
	service.Register(w.router)
	cart.Register(w.router, stores)
	payment.Register(w.router, stores, payment.Sandbox{})
	w.exec("INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES($1,$2,$3,'Main')", planOrgA, planShopA, planBranch)
	w.exec("INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES($1,$2,$3,$4,'Main',true)", planOrgA, planShopA, planBranch, planWarehouse)
	product := w.id("INSERT INTO tezroq.products(organization_id,store_id,category_id,name,unit) VALUES($1,$2,$3,'Atlas','pcs') RETURNING id", planOrgA, planShopA, w.category(planOrgA, planShopA, "Main"))
	variant := w.id("INSERT INTO tezroq.variants(organization_id,store_id,product_id,sku,price_minor,combination) VALUES($1,$2,$3,'ATLAS',100000,'{}') RETURNING id", planOrgA, planShopA, product)
	w.exec("UPDATE tezroq.products SET status='published' WHERE id=$1", product)
	w.exec("INSERT INTO tezroq.stock_balances(organization_id,store_id,warehouse_id,variant_id,on_hand) VALUES($1,$2,$3,$4,1000)", planOrgA, planShopA, planWarehouse, variant)
	return &planShop{w, variant}
}

// placed adds n old orders that the plan counts, at a time of Tashkent.
func (w *planWorld) placed(n int, at string) {
	w.t.Helper()
	err := pgx.BeginFunc(w.t.Context(), w.super, func(tx pgx.Tx) error {
		if _, err := tx.Exec(w.t.Context(), "SET LOCAL session_replication_role=replica"); err != nil {
			return err
		}
		_, err := tx.Exec(w.t.Context(), `INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason,created_at)
 SELECT $1,$2,gen_random_uuid(),1,$3,'pending','fixture',$4::timestamptz FROM generate_series(1,$5::int)`, planOrgA, planShopA, planOwnerA, at, n)
		return err
	})
	if err != nil {
		w.t.Fatal(err)
	}
}

// thisMonth is a time of the current month in Tashkent.
func (w *planWorld) thisMonth() string {
	return w.id("SELECT greatest(tezroq.plan_month(now())::timestamp AT TIME ZONE 'Asia/Tashkent',now()-interval '1 minute')::text")
}

func (w *planShop) buyer(telegram string) []string {
	w.t.Helper()
	body, _ := json.Marshal(map[string]string{"initData": signedInitData("1:test", telegram)})
	rec := w.send("POST", "/api/v1/auth/telegram", "", string(body), "Content-Type", "application/json")
	if rec.Code != 204 || len(rec.Result().Cookies()) != 1 {
		w.t.Fatal(rec.Code, rec.Body)
	}
	return []string{rec.Result().Cookies()[0].Value, telegram}
}

func (w *planShop) shop(buyer []string, path, key, body string) (int, map[string]any) {
	return w.call("POST", path, buyer[0], body, "X-Telegram-User", buyer[1], "Idempotency-Key", key)
}

func (w *planShop) basket(buyer []string) string {
	w.t.Helper()
	body := func(revision string) string {
		return fmt.Sprintf(`{"lines":[{"variant_id":%q,"quantity":"1"}],"name":"Ali","phone":"901112233"%s,"pricing_revision":%q}`, w.variant, options(planShopA, "cash", "pickup"), revision)
	}
	status, out := w.shop(buyer, planCheckout+"/preview", "", body(""))
	revision, _ := out["pricing_revision"].(string)
	if status != 200 || revision == "" {
		w.t.Fatal(status, out)
	}
	return body(revision)
}

// sideEffects are the records that a refused order must not leave.
func (w *planShop) sideEffects() string {
	w.t.Helper()
	return w.id(`SELECT (SELECT count(*) FROM tezroq.orders)||'/'||(SELECT count(*) FROM tezroq.reservations)||'/'||(SELECT count(*) FROM tezroq.outbox)
 ||'/'||(SELECT count(*) FROM tezroq.payment_attempts)||'/'||(SELECT sum(reserved) FROM tezroq.stock_balances)`)
}

func TestPlanOrderQuota(t *testing.T) {
	w := newPlanShop(t)
	now := w.thisMonth()
	w.placed(18, now)
	first, second := w.buyer("8001"), w.buyer("8002")
	basket := w.basket(first)

	// The shadow mode refuses nothing and starts no grace.
	w.mode("orders", "shadow")
	if status, out := w.shop(first, planCheckout, "one", basket); status != 201 {
		t.Fatal(status, out)
	}
	w.count(0, "SELECT count(*) FROM tezroq.plan_usage")
	w.mode("orders", "enforce")
	if used := w.used("orders"); used != 19 {
		t.Fatal(used)
	}
	// The buyer repeats the request after a lost answer. It counts once.
	if status, out := w.shop(first, planCheckout, "one", basket); status != 200 {
		t.Fatal(status, out)
	}
	// Order 20 needs no grace. Order 21 starts it.
	if status, out := w.shop(first, planCheckout, "two", basket); status != 201 {
		t.Fatal(status, out)
	}
	w.count(0, "SELECT count(*) FROM tezroq.plan_usage WHERE grace_at IS NOT NULL")
	if status, out := w.shop(second, planCheckout, "three", basket); status != 201 {
		t.Fatal(status, out)
	}
	w.count(1, "SELECT count(*) FROM tezroq.plan_usage WHERE metric='orders' AND grace_at IS NOT NULL")
	started := w.id("SELECT grace_at::text FROM tezroq.plan_usage")
	out := w.expect(200, "", "GET", quotaRoot+"plan", "owner-a", "")
	for _, x := range out["usage"].([]any) {
		if u := x.(map[string]any); u["metric"] == "orders" {
			grace, _ := u["grace"].(map[string]any)
			if u["used"] != 21.0 || u["limit"] != 20.0 || u["level"] != 100.0 || grace["extra"] != 5.0 || grace["ends_at"] == nil {
				t.Fatal(u)
			}
		}
	}

	t.Run("race for the last order", func(t *testing.T) {
		w.placed(3, now)
		buyers := [][]string{first, second, w.buyer("8003"), w.buyer("8004"), w.buyer("8005"), w.buyer("8006")}
		got := w.race(len(buyers), func(i int) (int, map[string]any) { return w.shop(buyers[i], planCheckout, "race", basket) })
		if got["201 "] != 1 || got["409 ORDER_UNAVAILABLE"] != 5 {
			t.Fatal(got)
		}
		if used := w.used("orders"); used != 25 {
			t.Fatal(used)
		}
	})

	t.Run("a refused order leaves nothing", func(t *testing.T) {
		before := w.sideEffects()
		status, out := w.shop(second, planCheckout, "refused", basket)
		if status != 409 || planCode(out) != "ORDER_UNAVAILABLE" {
			t.Fatal(status, out)
		}
		// The buyer sees neither the plan nor a number.
		raw, _ := json.Marshal(out)
		for _, word := range []string{"plan", "limit", "quota", "tarif", "20", "25"} {
			if strings.Contains(strings.ToLower(strings.ReplaceAll(string(raw), out["error"].(map[string]any)["request_id"].(string), "")), word) {
				t.Fatalf("%s in %s", word, raw)
			}
		}
		if after := w.sideEffects(); after != before {
			t.Fatal(before, after)
		}
		// The prior order still answers its own request.
		if status, out := w.shop(first, planCheckout, "one", basket); status != 200 {
			t.Fatal(status, out)
		}
	})

	t.Run("staff cannot go around the limit", func(t *testing.T) {
		seat := "/api/v1/stores/" + planShopA + "/"
		body := func(revision string, settings any) string {
			return fmt.Sprintf(`{"lines":[{"ID":"a","Item":{"VariantID":%q,"Unit":"pcs","Quantity":"1"}}],"warehouse":%q,"contact":"Ali","settings_version":%v,"pricing_revision":%q}`, w.variant, planWarehouse, settings, revision)
		}
		status, out := w.call("POST", seat+"checkout/preview", "owner-a", body("", 0))
		if status != 200 {
			t.Fatal(status, out)
		}
		body2 := body(out["pricing_revision"].(string), out["settings_version"])
		for _, path := range []string{"checkout", "orders"} {
			quotaDetail(t, w.expect(409, "LIMIT_REACHED", "POST", seat+path, "owner-a", body2, "Idempotency-Key", "staff"), "orders", 25, 20, "request_plan")
		}
	})

	t.Run("a change of the plan starts no new grace", func(t *testing.T) {
		w.paid("start", "-1 day", "1 day", true)
		if status, out := w.shop(second, planCheckout, "paid", basket); status != 201 {
			t.Fatal(status, out)
		}
		w.paid("", "", "", true)
		if status, out := w.shop(second, planCheckout, "free-again", basket); status != 409 || planCode(out) != "ORDER_UNAVAILABLE" {
			t.Fatal(status, out)
		}
		w.exec("UPDATE tezroq.stores SET time_zone='America/New_York' WHERE id=$1", planShopA)
		if used := w.used("orders"); used != 26 {
			t.Fatal(used)
		}
		w.count(1, "SELECT count(*) FROM tezroq.plan_usage WHERE grace_at::text=$1", started)
	})

	t.Run("old orders continue", func(t *testing.T) {
		// The store has more orders than the plan permits. Each action on an order works.
		seat := "/api/v1/stores/" + planShopA + "/orders"
		order := w.id("SELECT id FROM tezroq.orders ORDER BY id LIMIT 1")
		for version, status := range []string{"confirmed", "processing", "ready", "handed_over", "completed"} {
			if status == "completed" {
				w.expect(201, "", "POST", seat+"/"+order+"/payments", "owner-a", `{"amount_minor":"100000","currency":"UZS","method":"cash","reference":"r1","confirmed":true}`, "Idempotency-Key", "pay")
			}
			w.expect(200, "", "POST", seat+"/"+order+"/transitions", "owner-a", fmt.Sprintf(`{"expected_version":%d,"status":%q,"reason":"Test"}`, version+1, status), "Idempotency-Key", status)
		}
		cancelled := w.id("SELECT id FROM tezroq.orders WHERE status='pending' ORDER BY id LIMIT 1")
		before := w.used("orders")
		paid := w.expect(201, "", "POST", seat+"/"+cancelled+"/payments", "owner-a", `{"amount_minor":"1000","currency":"UZS","method":"cash","reference":"r2","confirmed":true}`, "Idempotency-Key", "pay-2")
		w.expect(200, "", "POST", seat+"/"+cancelled+"/transitions", "owner-a", `{"expected_version":1,"status":"cancelled","reason":"Test"}`, "Idempotency-Key", "cancel")
		refunds := "/api/v1/stores/" + planShopA + "/payments/" + paid["id"].(string) + "/refunds"
		for _, path := range []string{refunds, refunds + "/confirm"} {
			w.expect(201, "", "POST", path, "owner-a", `{"amount_minor":"1000","currency":"UZS","reason":"return"}`, "Idempotency-Key", "refund")
		}
		// A cancelled order still counts.
		if used := w.used("orders"); used != before {
			t.Fatal(used)
		}
		if status, _ := w.call("GET", seat, "owner-a", ""); status != 200 {
			t.Fatal(status)
		}
	})
}

func TestPlanOrderGrace(t *testing.T) {
	w := newPlanWorld(t)
	w.mode("orders", "enforce")
	now := w.thisMonth()
	place := func(units int64) error { return w.authorize(plan.Check{Action: plan.PlaceOrder, Units: units}) }
	grace := func(at string) {
		w.t.Helper()
		w.exec(`INSERT INTO tezroq.plan_usage(organization_id,store_id,metric,period,grace_at) VALUES($1,$2,'orders',tezroq.plan_month(now()),now()+$3::interval)
 ON CONFLICT(organization_id,store_id,metric,period) DO UPDATE SET grace_at=excluded.grace_at`, planOrgA, planShopA, at)
	}
	w.placed(20, now)
	for _, c := range []struct {
		plan  string
		extra int64
		limit int64
	}{{"", 5, 20}, {"start", 25, 500}, {"pro", 100, 2000}} {
		w.paid(c.plan, "-1 day", "1 day", true)
		if err := place(c.limit + c.extra - 20); err != nil {
			t.Fatal(c, err)
		}
		w.refused(place(c.limit+c.extra-19), false, 20, c.limit)
	}
	w.paid("", "", "", true)
	// The check that rolled back started no grace.
	w.count(0, "SELECT count(*) FROM tezroq.plan_usage WHERE grace_at IS NOT NULL")
	grace("-23 hours 59 minutes")
	if err := place(1); err != nil {
		t.Fatal(err)
	}
	grace("-24 hours")
	w.refused(place(1), false, 20, 20)
	// A larger plan gives its own limit, but no second grace of the month.
	w.paid("start", "-1 day", "1 day", true)
	if err := place(480); err != nil {
		t.Fatal(err)
	}
	w.refused(place(481), false, 20, 500)

	// The shadow mode counts what the enforce mode refuses, without a record of the grace.
	w.paid("", "", "", true)
	w.exec("DELETE FROM tezroq.plan_usage")
	w.mode("orders", "shadow")
	shadow := func(want int) {
		t.Helper()
		err := pgx.BeginFunc(t.Context(), w.api, func(tx pgx.Tx) error {
			if err := tenant.Scope(t.Context(), tx, planOrgA, planShopA); err != nil {
				return err
			}
			return plan.Authorize(t.Context(), tx, planOrgA, planShopA, plan.Check{Action: plan.PlaceOrder})
		})
		if err != nil {
			t.Fatal(err)
		}
		w.count(want, "SELECT coalesce(sum(shadow_refused),0)::int FROM tezroq.plan_usage")
	}
	shadow(0)
	w.placed(5, now)
	shadow(1)
	w.count(0, "SELECT count(*) FROM tezroq.plan_usage WHERE grace_at IS NOT NULL")
}

// The paid plan of the store ended on 31 January at 23:30 with 38 orders.
func TestPlanMonthBoundary(t *testing.T) {
	w := newPlanWorld(t)
	w.exec("ALTER TABLE tezroq.store_plan_grants DISABLE TRIGGER USER")
	w.exec("UPDATE tezroq.store_plan_grants SET starts_at='2026-01-01' WHERE plan_code='free'")
	w.exec(`INSERT INTO tezroq.store_plan_grants(organization_id,store_id,plan_code,plan_version,starts_at,ends_at,source,reason,actor_id)
 VALUES($1,$2,'start',1,'2026-01-01T00:00+05','2026-01-31T23:30+05','operator','Test',$3)`, planOrgA, planShopA, planOwnerB)
	w.placed(37, "2026-01-20T12:00+05")
	w.placed(1, "2026-01-31T23:59:59.999999+05")
	at := func(moment string) string {
		t.Helper()
		var got string
		err := pgx.BeginFunc(t.Context(), w.api, func(tx pgx.Tx) error {
			if err := tenant.Scope(t.Context(), tx, planOrgA, planShopA); err != nil {
				return err
			}
			return tx.QueryRow(t.Context(), `SELECT p.plan_code||' '||tezroq.plan_used('orders',$1::timestamptz)||'/'||tezroq.plan_limit('orders',$1::timestamptz)
 FROM tezroq.store_plan($1::timestamptz) p`, moment).Scan(&got)
		})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	for moment, want := range map[string]string{
		"2026-01-31T23:29+05": "start 38/500",
		"2026-01-31T23:30+05": "start 38/500",
		// The same moment in UTC is the last evening of January.
		"2026-01-31T18:59:59Z": "start 38/500",
		"2026-01-31T19:00Z":    "start 0/500",
		"2026-02-01T00:00+05":  "start 0/500",
		"2026-02-03T23:29+05":  "start 0/500",
		"2026-02-03T23:30+05":  "free 0/20",
	} {
		if got := at(moment); got != want {
			t.Errorf("%s: got %s, want %s", moment, got, want)
		}
	}
	w.placed(12, "2026-02-01T00:00+05")
	// February keeps its count when Free starts. January does not change.
	if got := at("2026-02-03T23:30+05"); got != "free 12/20" {
		t.Error(got)
	}
	if got := at("2026-01-31T23:30+05"); got != "start 38/500" {
		t.Error(got)
	}
}

func TestPlanQuoteOrders(t *testing.T) {
	w := newPlanShop(t)
	openForQuotes(t, w.conn(), planOrgA, planShopA, planOwnerA)
	svc := quote.Service{Organization: planOrgA, Store: planShopA, Actor: planOwnerA}
	run := func(fn func(tx pgx.Tx) error) error { return pgx.BeginFunc(t.Context(), w.api, fn) }
	offer := func() (id string) {
		t.Helper()
		err := run(func(tx pgx.Tx) (err error) {
			if id, err = svc.Request(t.Context(), tx, planWarehouse, "+998901112233", "Table"); err == nil {
				_, err = svc.Quote(t.Context(), tx, id, 0, quote.Offer{Total: 1000000, AdvancePercent: 50, ValidUntil: time.Now().Add(time.Hour)})
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	accept := func(id string) (order string, err error) {
		err = run(func(tx pgx.Tx) (err error) {
			order, err = svc.Accept(t.Context(), tx, id, 1)
			return err
		})
		return order, err
	}
	w.mode("orders", "enforce")
	w.placed(24, w.thisMonth())
	last, refused := offer(), offer()
	// A request and an offer are not orders.
	if used := w.used("orders"); used != 24 {
		t.Fatal(used)
	}
	order, err := accept(last)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := accept(last); err != nil || again != order {
		t.Fatal(again, err)
	}
	if used := w.used("orders"); used != 25 {
		t.Fatal(used)
	}
	_, err = accept(refused)
	w.refused(err, false, 25, 20)
	// The offer stays open. It works after the plan has a place again.
	w.count(1, "SELECT count(*) FROM tezroq.quotes WHERE id=$1 AND status='quoted' AND order_id IS NULL", refused)
	w.paid("start", "-1 day", "1 day", true)
	if _, err := accept(refused); err != nil {
		t.Fatal(err)
	}
}

func TestPlanOrderReversal(t *testing.T) {
	w := newPlanWorld(t)
	w.operators()
	w.mode("orders", "enforce")
	w.placed(25, w.thisMonth())
	order := w.id("SELECT order_id FROM tezroq.order_history LIMIT 1")
	path := operatorPath + "/orders/" + order + "/reversal"
	w.refused(w.authorize(plan.Check{Action: plan.PlaceOrder}), false, 25, 20)
	w.expect(422, "INVALID_FIELD", "POST", path, "root", `{"confirm":true}`)
	w.expect(403, "FORBIDDEN", "POST", path, "support", `{"confirm":true,"reason":"Duplicate"}`)
	w.expect(404, "NOT_FOUND", "POST", path, "owner-a", `{"confirm":true,"reason":"Duplicate"}`)
	w.expect(200, "", "POST", path, "root", `{"preview":true,"reason":"Duplicate"}`)
	w.count(0, "SELECT count(*) FROM tezroq.plan_usage_events")
	for range 2 {
		w.expect(200, "", "POST", path, "root", `{"confirm":true,"reason":"Duplicate"}`)
	}
	if used := w.used("orders"); used != 24 {
		t.Fatal(used)
	}
	w.count(1, "SELECT count(*) FROM tezroq.audit_log WHERE resource='plan_usage_events' AND actor_id=$1 AND store_id=$2", planRoot, planShopA)
	if err := w.authorize(plan.Check{Action: plan.PlaceOrder}); err != nil {
		t.Fatal(err)
	}
	w.expect(404, "NOT_FOUND", "POST", operatorPath+"/orders/"+planOwnerA+"/reversal", "root", `{"confirm":true,"reason":"Duplicate"}`)
	// The API role cannot write the usage itself.
	for _, sql := range []string{"INSERT INTO tezroq.plan_usage(organization_id,store_id,metric,period) VALUES($1,$2,'orders','2026-01-01')",
		"UPDATE tezroq.plan_usage SET grace_at=NULL WHERE organization_id=$1 AND store_id=$2", "DELETE FROM tezroq.plan_usage_events WHERE organization_id=$1 AND store_id=$2"} {
		if _, err := w.api.Exec(t.Context(), sql, planOrgA, planShopA); err == nil {
			t.Error(sql)
		}
	}
}

func (w *planWorld) conn() *pgx.Conn {
	w.t.Helper()
	c, err := w.super.Acquire(w.t.Context())
	if err != nil {
		w.t.Fatal(err)
	}
	w.t.Cleanup(c.Release)
	return c.Conn()
}
