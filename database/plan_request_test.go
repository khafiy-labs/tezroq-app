package database

import (
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/khafiy-labs/tezroq-app/internal/platform/plan/request"
)

const planPath = "/api/v1/stores/" + planShopA + "/plan"

func planBody(plan string, version int, note string) string {
	return fmt.Sprintf(`{"plan_code":%q,"plan_version":%d,"contact":{"kind":"phone","value":"90 123 45 67"},"note":%q,"consent":true}`, plan, version, note)
}

func TestPlanRequest(t *testing.T) {
	w := newPlanWorld(t)
	events := func(want int) {
		t.Helper()
		w.count(want, "SELECT count(*) FROM tezroq.outbox WHERE kind=$1", request.Submitted)
	}
	submit := func(status int, code, user, key, body string) map[string]any {
		t.Helper()
		return w.expect(status, code, "POST", planPath+"/requests", user, body, "Idempotency-Key", key)
	}
	cancel := func(status int, code, user string, r map[string]any) {
		t.Helper()
		w.expect(status, code, "POST", fmt.Sprintf("%s/requests/%s/cancel", planPath, r["id"]), user, fmt.Sprintf(`{"version":%v}`, r["version"]))
	}

	t.Run("overview", func(t *testing.T) {
		out := w.expect(200, "", "GET", planPath, "owner-a", "")
		if p := out["plan"].(map[string]any); p["code"] != "free" || p["ends_at"] != nil || p["access_until"] != nil || p["expired"] != false {
			t.Fatal(p)
		}
		if out["can_request"] != true || len(out["plans"].([]any)) != 3 || len(out["contacts"].([]any)) != 1 || out["request"] != nil {
			t.Fatal(out)
		}
		usage := map[string]map[string]any{}
		for _, x := range out["usage"].([]any) {
			u := x.(map[string]any)
			usage[u["metric"].(string)] = u
		}
		if u := usage["orders"]; u["limit"] != 20.0 || u["used"] != 0.0 || u["reset_at"] == nil || u["enforced"] != false {
			t.Fatal(u)
		}
		if u := usage["product_images"]; u["each"] != true || u["used"] != nil || u["limit"] != 4.0 {
			t.Fatal(u)
		}
		// An employee sees the plan, but no offer and no contact.
		out = w.expect(200, "", "GET", planPath, "staff-a", "")
		if out["plan"] == nil || out["can_request"] != false || out["plans"] != nil || out["contacts"] != nil {
			t.Fatal(out)
		}
		w.paid("start", "-30 days", "-1 hour", true)
		if p := w.expect(200, "", "GET", planPath, "owner-a", "")["plan"].(map[string]any); p["code"] != "start" || p["expired"] != true || p["access_until"] == nil {
			t.Fatal(p)
		}
		w.paid("", "", "", true)
	})

	t.Run("public list", func(t *testing.T) {
		names := func() (out []string) {
			for _, x := range w.expect(200, "", "GET", "/api/v1/plans", "", "")["plans"].([]any) {
				p := x.(map[string]any)
				out = append(out, fmt.Sprintf("%v %v %v %v", p["code"], p["version"], p["price_minor"], p["limits"].(map[string]any)["orders"]))
			}
			return out
		}
		want := []string{"free 1 0 20", "start 1 7.9e+06 500", "pro 1 1.49e+07 2000"}
		if got := names(); !slices.Equal(got, want) {
			t.Fatal(got)
		}
		// A visitor does not see a draft.
		w.exec("INSERT INTO tezroq.plan_versions(plan_code,version,price_minor) VALUES('pro',2,100)")
		if got := names(); !slices.Equal(got, want) {
			t.Fatal(got)
		}
		w.exec("DELETE FROM tezroq.plan_versions WHERE plan_code='pro' AND version=2")
	})

	t.Run("refused input", func(t *testing.T) {
		good := planBody("pro", 1, "")
		submit(422, "INVALID_PLAN_REQUEST", "owner-a", "", good)
		submit(422, "INVALID_PLAN_REQUEST", "owner-a", strings.Repeat("k", 129), good)
		submit(422, "INVALID_PLAN_REQUEST", "owner-a", "k", planBody("free", 1, ""))
		submit(422, "INVALID_PLAN_REQUEST", "owner-a", "k", planBody("gold", 1, ""))
		submit(422, "INVALID_PLAN_REQUEST", "owner-a", "k", strings.Replace(good, "true", "false", 1))
		submit(409, "PLAN_CHANGED", "owner-a", "k", planBody("pro", 2, ""))
		for _, field := range []string{`"status":"activated"`, `"price_minor":0`, `"store_id":"` + planShopB + `"`, `"requester_id":"` + planOwnerB + `"`} {
			submit(400, "INVALID_JSON", "owner-a", "k", strings.Replace(good, "{", "{"+field+",", 1))
		}
		w.expect(403, "INVALID_ORIGIN", "POST", planPath+"/requests", "owner-a", good, "Idempotency-Key", "k", "Origin", "https://evil.example.org")
		w.count(0, "SELECT count(*) FROM tezroq.plan_requests")
		events(0)
	})

	t.Run("roles and stores", func(t *testing.T) {
		submit(403, "FORBIDDEN", "staff-a", "k", planBody("pro", 1, ""))
		w.expect(403, "FORBIDDEN", "GET", planPath+"/requests", "staff-a", "")
		submit(404, "STORE_NOT_FOUND", "owner-b", "k", planBody("pro", 1, ""))
		w.expect(404, "STORE_NOT_FOUND", "GET", planPath, "owner-b", "")
		w.expect(404, "STORE_NOT_FOUND", "GET", planPath+"/requests", "owner-b", "")
		if status, _ := w.call("GET", planPath, "nobody", ""); status != 401 {
			t.Fatal(status)
		}
	})

	var first map[string]any
	t.Run("submit once", func(t *testing.T) {
		body := planBody("pro", 1, "<script>alert(1)</script>\u202e")
		var wg sync.WaitGroup
		codes := make([]string, 8)
		for i := range codes {
			wg.Go(func() {
				status, out := w.call("POST", planPath+"/requests", "owner-a", body, "Idempotency-Key", fmt.Sprint("key-", i%2))
				codes[i] = fmt.Sprint(status, planCode(out))
			})
		}
		wg.Wait()
		created := 0
		for _, c := range codes {
			switch c {
			case "201":
				created++
			case "409PLAN_REQUEST_OPEN", "409CONFLICT":
			default:
				t.Fatal(codes)
			}
		}
		if created == 0 {
			t.Fatal(codes)
		}
		w.count(1, "SELECT count(*) FROM tezroq.plan_requests")
		events(1)
		first = w.expect(200, "", "GET", planPath, "owner-a", "")["request"].(map[string]any)
		// The text stays text. The panel must not render it as HTML.
		if first["note"] != "<script>alert(1)</script>" || first["contact"] != "+998901234567" || first["status"] != "submitted" {
			t.Fatal(first)
		}
		var key string
		if err := w.super.QueryRow(t.Context(), "SELECT request_key FROM tezroq.plan_requests").Scan(&key); err != nil {
			t.Fatal(err)
		}
		if again := submit(201, "", "owner-a", key, body); again["id"] != first["id"] {
			t.Fatal(again)
		}
		submit(409, "IDEMPOTENCY_KEY_REUSED", "owner-a", key, planBody("start", 1, ""))
		submit(409, "PLAN_REQUEST_OPEN", "owner-a", "other", planBody("start", 1, ""))
		events(1)
		// A request opens nothing.
		if p := w.expect(200, "", "GET", planPath, "owner-a", "")["plan"].(map[string]any); p["code"] != "free" {
			t.Fatal(p)
		}
		w.count(0, "SELECT count(*) FROM tezroq.store_plan_grants WHERE plan_code<>'free'")
	})

	t.Run("no contact in the records", func(t *testing.T) {
		w.count(0, "SELECT count(*) FROM tezroq.outbox o WHERE to_jsonb(o)::text LIKE '%901234567%'")
		w.count(0, "SELECT count(*) FROM tezroq.audit_log a WHERE to_jsonb(a)::text LIKE '%901234567%' OR to_jsonb(a)::text LIKE '%script%'")
	})

	t.Run("cancel once", func(t *testing.T) {
		cancel(403, "FORBIDDEN", "staff-a", first)
		cancel(404, "STORE_NOT_FOUND", "owner-b", first)
		foreign := strings.Replace(planPath, planShopA, planShopB, 1)
		w.expect(404, "PLAN_REQUEST_NOT_FOUND", "POST", fmt.Sprintf("%s/requests/%s/cancel", foreign, first["id"]), "owner-b", `{"version":1}`)
		cancel(409, "PLAN_REQUEST_CHANGED", "owner-a", map[string]any{"id": first["id"], "version": 7})
		cancel(404, "PLAN_REQUEST_NOT_FOUND", "owner-a", map[string]any{"id": "x", "version": 1})
		var wg sync.WaitGroup
		codes := make([]int, 6)
		for i := range codes {
			wg.Go(func() {
				codes[i], _ = w.call("POST", fmt.Sprintf("%s/requests/%s/cancel", planPath, first["id"]), "owner-a", `{"version":1}`)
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
		w.count(1, "SELECT count(*) FROM tezroq.plan_requests WHERE status='cancelled' AND version=2 AND closed_at IS NOT NULL")
	})

	t.Run("operator took the request", func(t *testing.T) {
		r := submit(201, "", "owner-a", "second", planBody("start", 1, ""))
		w.exec("UPDATE tezroq.plan_requests SET status='contacting',version=2,decided_by=$2 WHERE id::text=$1", r["id"], planOwnerB)
		cancel(409, "PLAN_REQUEST_CHANGED", "owner-a", r)
		r["version"] = 2
		cancel(200, "", "owner-a", r)
		w.expect(200, "", "GET", planPath+"/requests", "owner-a", "")
	})

	t.Run("daily limit", func(t *testing.T) {
		for i := range 3 {
			cancel(200, "", "owner-a", submit(201, "", "owner-a", fmt.Sprint("day-", i), planBody("pro", 1, "")))
		}
		submit(429, "PLAN_REQUEST_LIMIT", "owner-a", "day-9", planBody("pro", 1, ""))
	})

	t.Run("new version", func(t *testing.T) {
		w.exec("INSERT INTO tezroq.plan_versions(plan_code,version,price_minor) VALUES('pro',2,1)")
		w.exec(`INSERT INTO tezroq.plan_entitlements(plan_code,plan_version,metric,kind,amount)
 SELECT plan_code,2,metric,kind,amount FROM tezroq.plan_entitlements WHERE plan_code='pro' AND plan_version=1`)
		pathB := strings.Replace(planPath, planShopA, planShopB, 1) + "/requests"
		// A draft is not an offer.
		w.expect(409, "PLAN_CHANGED", "POST", pathB, "owner-b", planBody("pro", 2, ""), "Idempotency-Key", "k")
		w.exec("UPDATE tezroq.plan_versions SET published_at=now() WHERE plan_code='pro' AND version=2")
		w.expect(409, "PLAN_CHANGED", "POST", pathB, "owner-b", planBody("pro", 1, ""), "Idempotency-Key", "k")
		w.expect(201, "", "POST", pathB, "owner-b", planBody("pro", 2, ""), "Idempotency-Key", "k")
	})

	t.Run("suspended store", func(t *testing.T) {
		w.exec("UPDATE tezroq.stores SET suspended_at=now(),suspended_reason='Test' WHERE id=$1", planShopA)
		submit(403, "STORE_SUSPENDED", "owner-a", "late", planBody("pro", 1, ""))
		w.expect(200, "", "GET", planPath, "owner-a", "")
	})
}
