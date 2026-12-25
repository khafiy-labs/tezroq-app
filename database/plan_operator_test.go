package database

import (
	"crypto/sha256"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

const (
	planRoot     = "00000000-1740-4000-8000-000000000008"
	planSupport  = "00000000-1740-4000-8000-000000000009"
	operatorPath = "/api/v1/platform/stores/" + planShopA + "/plan"
)

// operators adds a platform admin with the plan permission and one without it.
func (w *planWorld) operators() {
	w.t.Helper()
	w.exec("INSERT INTO tezroq.users(id,email) VALUES($1,'plan-root@example.org'),($2,'plan-support@example.org')", planRoot, planSupport)
	for name, email := range map[string]string{"root": "plan-root@example.org", "support": "plan-support@example.org"} {
		w.exec("SELECT tezroq.add_platform_admin($1)", email)
		sum := sha256.Sum256([]byte(name))
		w.exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES($1,'email',$2)", sum[:], email)
	}
	w.count(1, "SELECT count(*) WHERE tezroq.allow_plan_operator('plan-root@example.org')")
}

func planTime(after time.Duration) string {
	return time.Now().Add(after).UTC().Format(time.RFC3339Nano)
}

const day = 24 * time.Hour

func TestPlanOperator(t *testing.T) {
	w := newPlanWorld(t)
	w.operators()
	post := func(status int, code, user, path, key, body string) map[string]any {
		t.Helper()
		return w.expect(status, code, "POST", operatorPath+path, user, body, "Idempotency-Key", key)
	}
	grant := func(plan, extra string) string {
		return fmt.Sprintf(`{"plan_code":%q,"plan_version":1,"ends_at":%q,"reason":"Shartnoma",%s}`, plan, planTime(30*day), extra)
	}
	first := func(out map[string]any, list string) map[string]any {
		t.Helper()
		return out[list].([]any)[0].(map[string]any)
	}
	code := func(out map[string]any) string { return out["plan"].(map[string]any)["code"].(string) }
	clear := func() {
		t.Helper()
		w.paid("", "", "", true)
		w.exec("ALTER TABLE tezroq.plan_overrides DISABLE TRIGGER guard")
		w.exec("DELETE FROM tezroq.plan_overrides")
		w.exec("ALTER TABLE tezroq.plan_overrides ENABLE TRIGGER guard")
	}

	t.Run("permission", func(t *testing.T) {
		good := grant("pro", `"confirm":true`)
		for user, want := range map[string]string{"owner-a": "404NOT_FOUND", "staff-a": "404NOT_FOUND", "support": "403FORBIDDEN"} {
			for _, path := range []string{"/grants", "/overrides", "/grants/" + planOwnerA + "/end", "/requests/" + planOwnerA + "/status"} {
				status, out := w.call("POST", operatorPath+path, user, good, "Idempotency-Key", "k")
				if got := fmt.Sprint(status, planCode(out)); got != want {
					t.Errorf("%s %s: %s", user, path, got)
				}
			}
			if status, out := w.call("GET", operatorPath, user, ""); fmt.Sprint(status, planCode(out)) != want {
				t.Errorf("%s: %d %v", user, status, out)
			}
		}
		w.expect(403, "INVALID_ORIGIN", "POST", operatorPath+"/grants", "root", good, "Idempotency-Key", "k", "Origin", "https://evil.example.org")
		// The functions protect themselves without the HTTP handler.
		for _, actor := range []string{planOwnerA, planSupport} {
			for _, sql := range []string{"SELECT tezroq.platform_store_plan('" + planShopA + "')", "SELECT tezroq.platform_plan_change('" + planShopA + "','grant','{}','k','x')"} {
				err := pgx.BeginFunc(t.Context(), w.api, func(tx pgx.Tx) error {
					if err := tenant.Audit(t.Context(), tx, actor, "test"); err != nil {
						return err
					}
					_, err := tx.Exec(t.Context(), sql)
					return err
				})
				planRefused(t, err, "42501", "")
			}
		}
		for _, sql := range []string{"SELECT tezroq.allow_plan_operator('plan-support@example.org')", "UPDATE tezroq.platform_admins SET manages_plans=true",
			"SELECT tezroq.plan_add_grant('" + planOrgA + "','" + planShopA + "','" + planRoot + "','{}','k','x')"} {
			_, err := w.api.Exec(t.Context(), sql)
			planRefused(t, err, "42501", "")
		}
		w.count(0, "SELECT count(*) FROM tezroq.store_plan_grants WHERE plan_code<>'free'")
	})

	t.Run("refused input", func(t *testing.T) {
		post(422, "INVALID_FIELD", "root", "/grants", "", grant("pro", `"confirm":true`))
		post(422, "INVALID_FIELD", "root", "/grants", "k", grant("pro", `"confirm":false`))
		post(422, "INVALID_FIELD", "root", "/grants", "k", grant("pro", `"confirm":true,"preview":true`))
		post(422, "INVALID_FIELD", "root", "/grants", "k", grant("free", `"confirm":true`))
		post(422, "INVALID_FIELD", "root", "/grants", "k", strings.Replace(grant("pro", `"confirm":true`), "Shartnoma", " ", 1))
		// A paid plan needs an exact end.
		post(422, "INVALID_FIELD", "root", "/grants", "k", `{"plan_code":"pro","plan_version":1,"reason":"x","confirm":true}`)
		post(422, "INVALID_FIELD", "root", "/grants", "k", strings.Replace(grant("pro", `"confirm":true`), `"plan_version":1`, `"plan_version":2`, 1))
		for _, period := range []string{
			fmt.Sprintf(`"ends_at":%q`, planTime(-day)), fmt.Sprintf(`"ends_at":%q`, planTime(1000*day)),
			fmt.Sprintf(`"starts_at":%q,"ends_at":%q`, planTime(-day), planTime(day)), fmt.Sprintf(`"starts_at":%q,"ends_at":%q`, planTime(2*day), planTime(day)),
		} {
			post(422, "INVALID_FIELD", "root", "/grants", "k", `{"plan_code":"pro","plan_version":1,"reason":"x","confirm":true,`+period+`}`)
		}
		// The API has no payment. It refuses each claim about one.
		for _, field := range []string{`"paid":true`, `"amount_minor":14900000`, `"payment_id":"x"`, `"store_id":"` + planShopB + `"`, `"actor_id":"` + planOwnerA + `"`} {
			post(400, "INVALID_JSON", "root", "/grants", "k", grant("pro", `"confirm":true,`+field))
		}
		unknown := strings.Replace(operatorPath, planShopA, planOwnerA, 1)
		w.expect(404, "NOT_FOUND", "POST", unknown+"/grants", "root", grant("pro", `"confirm":true`), "Idempotency-Key", "k")
		w.expect(404, "NOT_FOUND", "GET", unknown, "root", "")
		w.count(0, "SELECT count(*) FROM tezroq.store_plan_grants WHERE plan_code<>'free'")
	})

	t.Run("preview", func(t *testing.T) {
		out := post(200, "", "root", "/grants", "preview", grant("pro", `"preview":true`))
		if code(out) != "pro" || first(out, "grants")["plan_code"] != "pro" {
			t.Fatal(out)
		}
		w.count(0, "SELECT count(*) FROM tezroq.store_plan_grants WHERE plan_code<>'free'")
		if out := w.expect(200, "", "GET", operatorPath, "root", ""); code(out) != "free" {
			t.Fatal(out)
		}
	})

	t.Run("one grant for parallel approvals", func(t *testing.T) {
		r := w.expect(201, "", "POST", planPath+"/requests", "owner-a", planBody("pro", 1, "Izoh matni"), "Idempotency-Key", "owner")
		post(200, "", "root", "/requests/"+r["id"].(string)+"/status", "", `{"version":1,"status":"contacting"}`)
		// The operator still has the first version on the screen.
		approve := func(version int, plan string) string {
			return strings.Replace(grant(plan, `"confirm":true`), "{", fmt.Sprintf(`{"request":{"id":%q,"version":%d},`, r["id"], version), 1)
		}
		post(409, "PLAN_STALE", "root", "/grants", "stale", approve(1, "pro"))
		post(422, "INVALID_FIELD", "root", "/grants", "other", approve(2, "start"))
		body := approve(2, "pro")
		var wg sync.WaitGroup
		codes := make([]string, 6)
		for i := range codes {
			wg.Go(func() {
				status, out := w.call("POST", operatorPath+"/grants", "root", body, "Idempotency-Key", fmt.Sprint("approve-", i%2))
				codes[i] = fmt.Sprint(status, planCode(out))
			})
		}
		wg.Wait()
		done := 0
		for _, c := range codes {
			if c == "200" {
				done++
			} else if c != "409PLAN_STALE" {
				t.Fatal(codes)
			}
		}
		// The winner and the repeats of its key succeed.
		if done != 3 {
			t.Fatal(codes)
		}
		w.count(1, "SELECT count(*) FROM tezroq.store_plan_grants WHERE plan_code='pro' AND request_id IS NOT NULL AND actor_id=$1 AND NOT trial", planRoot)
		w.count(1, "SELECT count(*) FROM tezroq.plan_requests WHERE status='activated' AND decided_by=$1", planRoot)
		if p := w.expect(200, "", "GET", planPath, "owner-a", ""); code(p) != "pro" || p["request"] != nil {
			t.Fatal(p)
		}
		// A closed request does not open a second plan.
		post(409, "PLAN_STALE", "root", "/grants", "again", approve(3, "pro"))
		post(409, "PLAN_STALE", "root", "/requests/"+r["id"].(string)+"/status", "", `{"version":3,"status":"rejected","reason":"x"}`)
		// Store B keeps its plan.
		w.count(1, "SELECT count(*) FROM tezroq.store_plan_grants WHERE store_id=$1", planShopB)
		out := w.expect(200, "", "GET", operatorPath, "root", "")
		if strings.Contains(fmt.Sprint(out), "901234567") || strings.Contains(fmt.Sprint(out), "Izoh matni") {
			t.Fatal("the store view has the contact or the note")
		}
		if a := first(out, "audit"); a["actor"] != "plan-root@example.org" || a["diff"] == nil {
			t.Fatal(a)
		}
	})

	t.Run("idempotency", func(t *testing.T) {
		clear()
		body := grant("start", `"trial":true,"confirm":true`)
		post(200, "", "root", "/grants", "trial", body)
		if out := post(200, "", "root", "/grants", "trial", body); len(out["grants"].([]any)) != 2 || first(out, "grants")["trial"] != true {
			t.Fatal(out)
		}
		post(409, "IDEMPOTENCY_KEY_REUSED", "root", "/grants", "trial", grant("pro", `"confirm":true`))
		post(409, "PLAN_OVERLAP", "root", "/grants", "second", grant("pro", `"confirm":true`))
	})

	end := func(status int, code string, g map[string]any, fields string) map[string]any {
		t.Helper()
		return post(status, code, "root", fmt.Sprintf("/grants/%s/end", g["id"]), "", fmt.Sprintf(`{"version":%v,"reason":"Kelishuv","confirm":true,%s}`, g["version"], fields))
	}
	t.Run("extend and schedule", func(t *testing.T) {
		clear()
		g := first(post(200, "", "root", "/grants", "g1", grant("pro", `"confirm":true`)), "grants")
		end(422, "INVALID_FIELD", g, `"now":false`)
		end(422, "INVALID_FIELD", g, fmt.Sprintf(`"now":true,"ends_at":%q`, planTime(day)))
		end(422, "INVALID_FIELD", g, fmt.Sprintf(`"ends_at":%q`, planTime(-day)))
		longer := fmt.Sprintf(`"ends_at":%q`, planTime(60*day))
		var wg sync.WaitGroup
		codes := make([]int, 5)
		for i := range codes {
			wg.Go(func() {
				codes[i], _ = w.call("POST", fmt.Sprintf("%s/grants/%s/end", operatorPath, g["id"]), "root", `{"version":1,"reason":"x","confirm":true,`+longer+`}`)
			})
		}
		wg.Wait()
		done := 0
		for _, c := range codes {
			if c == 200 {
				done++
			} else if c != 409 {
				t.Fatal(codes)
			}
		}
		if done != 1 {
			t.Fatal(codes)
		}
		w.count(1, "SELECT count(*) FROM tezroq.store_plan_grants WHERE plan_code='pro' AND version=2 AND expiry_grace AND ends_at>now()+interval '59 days'")
		g["version"] = 2
		// A scheduled end has no 72 hours. The preview shows the plan after the end.
		soon := planTime(5 * day)
		preview := post(200, "", "root", fmt.Sprintf("/grants/%s/end", g["id"]), "", fmt.Sprintf(`{"version":2,"reason":"x","preview":true,"ends_at":%q}`, soon))
		if code(preview) != "free" {
			t.Fatal(preview)
		}
		out := end(200, "", g, fmt.Sprintf(`"ends_at":%q`, soon))
		if code(out) != "pro" || first(out, "grants")["ends_at"] != first(out, "grants")["access_until"] {
			t.Fatal(out)
		}
		// The next plan starts at the scheduled end.
		next := fmt.Sprintf(`{"plan_code":"start","plan_version":1,"starts_at":%q,"ends_at":%q,"reason":"x","confirm":true}`, soon, planTime(40*day))
		out = post(200, "", "root", "/grants", "next", next)
		w.count(2, "SELECT count(*) FROM tezroq.store_plan_grants WHERE plan_code<>'free' AND store_id=$1", planShopA)
		// The future grant can stop before its start.
		if out = end(200, "", first(out, "grants"), `"now":true`); code(out) != "pro" {
			t.Fatal(out)
		}
		w.count(1, "SELECT count(*) FROM tezroq.store_plan_grants WHERE plan_code='start' AND ends_at=starts_at")
	})

	t.Run("replace", func(t *testing.T) {
		clear()
		g := first(post(200, "", "root", "/grants", "r1", grant("start", `"confirm":true`)), "grants")
		replace := func(version int) string {
			return grant("pro", fmt.Sprintf(`"confirm":true,"replaces":{"id":%q,"version":%d}`, g["id"], version))
		}
		post(409, "PLAN_STALE", "root", "/grants", "r2", replace(9))
		if out := post(200, "", "root", "/grants", "r2", replace(1)); code(out) != "pro" {
			t.Fatal(out)
		}
		w.count(1, "SELECT count(*) FROM tezroq.store_plan_grants WHERE plan_code='start' AND ends_at<=now() AND NOT expiry_grace AND change_reason IS NOT NULL")
	})

	t.Run("72 hours", func(t *testing.T) {
		w.paid("pro", "-30 days", "-1 hour", true)
		out := w.expect(200, "", "GET", operatorPath, "root", "")
		if code(out) != "pro" {
			t.Fatal(out)
		}
		g := first(out, "grants")
		if g["plan_code"] != "pro" {
			t.Fatal(g)
		}
		if out = end(200, "", g, `"now":true`); code(out) != "free" {
			t.Fatal("the plan did not stop", out["plan"])
		}
		g["version"] = 2
		end(409, "PLAN_CLOSED", g, fmt.Sprintf(`"ends_at":%q`, planTime(day)))
		w.paid("pro", "-30 days", "-73 hours", true)
		if out = w.expect(200, "", "GET", operatorPath, "root", ""); code(out) != "free" {
			t.Fatal(out)
		}
	})

	t.Run("override", func(t *testing.T) {
		clear()
		w.mode("products", "enforce")
		body := func(metric string, amount int) string {
			return fmt.Sprintf(`{"metric":%q,"amount":%d,"ends_at":%q,"reason":"Aksiya","confirm":true}`, metric, amount, planTime(day))
		}
		post(422, "INVALID_FIELD", "root", "/overrides", "o", body("unknown", 5))
		// The operator cannot exceed the security limit.
		post(422, "INVALID_FIELD", "root", "/overrides", "o", body("products", 10001))
		post(422, "INVALID_FIELD", "root", "/overrides", "o", body("products", -1))
		sixty := body("products", 60)
		out := post(200, "", "root", "/overrides", "o", sixty)
		post(200, "", "root", "/overrides", "o", sixty)
		w.count(1, "SELECT count(*) FROM tezroq.plan_overrides")
		if err := w.authorize(plan.Check{Action: plan.AddProduct, Member: planOwner, Units: 60}); err != nil {
			t.Fatal(err)
		}
		w.refused(w.authorize(plan.Check{Action: plan.AddProduct, Member: planOwner, Units: 61}), false, 0, 60)
		post(409, "PLAN_OVERLAP", "root", "/overrides", "o2", body("products", 70))
		o := first(out, "overrides")
		path := fmt.Sprintf("/overrides/%s/end", o["id"])
		post(409, "PLAN_STALE", "root", path, "", `{"version":9,"reason":"x","now":true,"confirm":true}`)
		post(200, "", "root", path, "", `{"version":1,"reason":"x","now":true,"confirm":true}`)
		post(409, "PLAN_CLOSED", "root", path, "", `{"version":2,"reason":"x","now":true,"confirm":true}`)
		w.refused(w.authorize(plan.Check{Action: plan.AddProduct, Member: planOwner, Units: 51}), false, 0, 50)
	})

	t.Run("reject", func(t *testing.T) {
		r := w.expect(201, "", "POST", planPath+"/requests", "owner-a", planBody("start", 1, ""), "Idempotency-Key", "reject")
		path := "/requests/" + r["id"].(string) + "/status"
		post(422, "INVALID_FIELD", "root", path, "", `{"version":1,"status":"rejected"}`)
		// Only a grant activates a request.
		post(422, "INVALID_FIELD", "root", path, "", `{"version":1,"status":"activated"}`)
		w.expect(404, "NOT_FOUND", "POST", strings.Replace(operatorPath, planShopA, planShopB, 1)+path, "root", `{"version":1,"status":"contacting"}`)
		post(200, "", "root", path, "", `{"version":1,"status":"rejected","reason":"ichki sabab"}`)
		for _, body := range []map[string]any{w.expect(200, "", "GET", planPath+"/requests", "owner-a", ""), w.expect(200, "", "GET", planPath, "owner-a", "")} {
			if strings.Contains(fmt.Sprint(body), "ichki sabab") {
				t.Fatal("the owner sees the internal reason")
			}
		}
		w.count(0, "SELECT count(*) FROM tezroq.audit_log WHERE diff::text LIKE '%ichki sabab%'")
	})

	t.Run("revoked operator", func(t *testing.T) {
		clear()
		w.exec("SELECT tezroq.allow_plan_operator('plan-root@example.org',false)")
		post(403, "FORBIDDEN", "root", "/grants", "late", grant("pro", `"confirm":true`))
		w.exec("SELECT tezroq.allow_plan_operator('plan-root@example.org')")
		w.exec("SELECT tezroq.remove_platform_admin('plan-root@example.org')")
		post(404, "NOT_FOUND", "root", "/grants", "late", grant("pro", `"confirm":true`))
		// A return as an admin does not return the permission.
		w.exec("SELECT tezroq.add_platform_admin('plan-root@example.org')")
		post(403, "FORBIDDEN", "root", "/grants", "late", grant("pro", `"confirm":true`))
		w.count(0, "SELECT count(*) FROM tezroq.store_plan_grants WHERE plan_code<>'free'")
	})
}
