package database

import (
	"encoding/json"
	"fmt"
	"maps"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

const (
	platformPath = "/api/v1/platform"
	planPathB    = "/api/v1/stores/" + planShopB + "/plan"
)

// versions returns the versions of one plan in the catalog answer.
func versions(t *testing.T, catalog map[string]any, code string) []map[string]any {
	t.Helper()
	for _, x := range catalog["plans"].([]any) {
		p := x.(map[string]any)
		if p["code"] != code {
			continue
		}
		var out []map[string]any
		for _, v := range p["versions"].([]any) {
			out = append(out, v.(map[string]any))
		}
		return out
	}
	t.Fatal("no plan", code)
	return nil
}

func TestPlanCatalog(t *testing.T) {
	w := newPlanWorld(t)
	w.operators()
	read := func() map[string]any { return w.expect(200, "", "GET", platformPath+"/plans", "root", "") }
	base := versions(t, read(), "pro")[0]
	limits := base["limits"].(map[string]any)
	draft := func(revision any, price any, change map[string]any) string {
		merged := maps.Clone(limits)
		for k, v := range change {
			if merged[k] = v; v == nil {
				delete(merged, k)
			}
		}
		raw, _ := json.Marshal(map[string]any{"revision": revision, "price_minor": price, "limits": merged})
		return string(raw)
	}
	save := func(status int, code, plan, body string) map[string]any {
		t.Helper()
		return w.expect(status, code, "PUT", platformPath+"/plans/"+plan+"/draft", "root", body)
	}
	publish := func(status int, code, plan string, revision any) map[string]any {
		t.Helper()
		return w.expect(status, code, "POST", platformPath+"/plans/"+plan+"/draft/publish", "root", fmt.Sprintf(`{"revision":%q,"confirm":true}`, revision))
	}

	t.Run("permission", func(t *testing.T) {
		for user, want := range map[string]string{"owner-a": "404NOT_FOUND", "staff-a": "404NOT_FOUND", "support": "403FORBIDDEN"} {
			for _, call := range [][2]string{{"GET", "/plans"}, {"PUT", "/plans/pro/draft"}, {"POST", "/plans/pro/draft/publish"}, {"GET", "/plan-requests"}, {"GET", "/plan-requests/" + planOwnerA}} {
				if status, out := w.call(call[0], platformPath+call[1], user, draft(nil, 1, nil)); fmt.Sprint(status, planCode(out)) != want {
					t.Errorf("%s %v: %d %v", user, call, status, out)
				}
			}
		}
		w.expect(404, "NOT_FOUND", "GET", platformPath+"/me", "owner-a", "")
		for user, want := range map[string]bool{"support": false, "root": true} {
			if out := w.expect(200, "", "GET", platformPath+"/me", user, ""); out["manages_plans"] != want {
				t.Error(user, out)
			}
		}
		w.expect(403, "INVALID_ORIGIN", "PUT", platformPath+"/plans/pro/draft", "root", draft(nil, 1, nil), "Origin", "https://evil.example.org")
		for _, sql := range []string{"SELECT tezroq.platform_plan_catalog()", "SELECT tezroq.platform_plan_draft('pro',NULL,1,'{}',false)",
			"SELECT tezroq.platform_plan_requests('all',NULL,NULL,NULL,25)", "SELECT tezroq.platform_plan_request('" + planOwnerA + "')",
			"SELECT tezroq.store_plans(now())"} {
			err := pgx.BeginFunc(t.Context(), w.api, func(tx pgx.Tx) error {
				if err := tenant.Audit(t.Context(), tx, planSupport, "test"); err != nil {
					return err
				}
				_, err := tx.Exec(t.Context(), sql)
				return err
			})
			planRefused(t, err, "42501", "")
		}
		w.count(0, "SELECT count(*) FROM tezroq.plan_versions WHERE published_at IS NULL")
	})

	t.Run("refused draft", func(t *testing.T) {
		field := func(want, plan, body string) {
			t.Helper()
			if e := save(422, "INVALID_FIELD", plan, body)["error"].(map[string]any); e["field"] != want {
				t.Fatal(e, want)
			}
		}
		field("price_minor", "pro", draft(nil, -1, nil))
		field("price_minor", "pro", draft(nil, nil, nil))
		field("price_minor", "pro", draft(nil, 10_000_000_001, nil))
		field("price_minor", "free", draft(nil, 1, nil))
		for _, bad := range []any{nil, -1, 1.5, "5", true, 20001} {
			field("limits.orders", "pro", draft(nil, 1, map[string]any{"orders": bad}))
		}
		field("limits", "pro", draft(nil, 1, map[string]any{"payments": 5}))
		field("limits", "pro", `{"revision":null,"price_minor":1}`)
		save(400, "INVALID_JSON", "pro", `{"revision":null,"price_minor":1,"limits":{},"published_at":"2026-01-01"}`)
		save(404, "NOT_FOUND", "gold", draft(nil, 1, nil))
		save(409, "PLAN_STALE", "pro", draft("x", 1, nil))
		publish(409, "PLAN_STALE", "pro", "x")
		w.expect(422, "INVALID_FIELD", "POST", platformPath+"/plans/pro/draft/publish", "root", `{"revision":"x"}`)
		w.count(0, "SELECT count(*) FROM tezroq.plan_versions WHERE published_at IS NULL")
	})

	t.Run("draft and publication", func(t *testing.T) {
		w.paid("pro", "-1 day", "30 days", true)
		save(200, "", "pro", draft(nil, 19900000, map[string]any{"orders": 3000}))
		// The first draft is not lost if two operators start one.
		save(409, "PLAN_STALE", "pro", draft(nil, 1, nil))
		first := versions(t, read(), "pro")[0]
		if first["version"] != 2.0 || first["published_at"] != nil || first["created_by"] != "plan-root@example.org" || first["revision"] == nil {
			t.Fatal(first)
		}
		// The owner sees no draft, and nobody can grant it.
		if out := fmt.Sprint(w.expect(200, "", "GET", planPathB, "owner-b", "")); strings.Contains(out, "1.99e+07") {
			t.Fatal(out)
		}
		w.expect(422, "INVALID_FIELD", "POST", platformPath+"/stores/"+planShopB+"/plan/grants", "root",
			fmt.Sprintf(`{"plan_code":"pro","plan_version":2,"ends_at":%q,"reason":"x","confirm":true}`, planTime(day)), "Idempotency-Key", "draft")

		save(200, "", "pro", draft(first["revision"], 19900000, map[string]any{"orders": 4000}))
		second := versions(t, read(), "pro")[0]
		if second["version"] != 2.0 || second["revision"] == first["revision"] || second["limits"].(map[string]any)["orders"] != 4000.0 {
			t.Fatal(second)
		}
		publish(409, "PLAN_STALE", "pro", first["revision"])

		var wg sync.WaitGroup
		codes := make([]int, 4)
		for i := range codes {
			wg.Go(func() {
				codes[i], _ = w.call("POST", platformPath+"/plans/pro/draft/publish", "root", fmt.Sprintf(`{"revision":%q,"confirm":true}`, second["revision"]))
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
		all := versions(t, read(), "pro")
		if len(all) != 2 || all[0]["published_by"] != "plan-root@example.org" || all[0]["revision"] != nil || all[0]["stores"] != 0.0 {
			t.Fatal(all)
		}
		// The store keeps the version that it got, and the old version does not change.
		if all[1]["stores"] != 1.0 || fmt.Sprint(all[1]["limits"]) != fmt.Sprint(limits) {
			t.Fatal(all[1])
		}
		if p := w.expect(200, "", "GET", planPath, "owner-a", "")["plan"].(map[string]any); p["version"] != 1.0 {
			t.Fatal(p)
		}
		_, err := w.super.Exec(t.Context(), "UPDATE tezroq.plan_versions SET price_minor=1 WHERE plan_code='pro' AND version=2")
		planRefused(t, err, "23514", "plan_version_published")
		// A new grant uses the new version.
		w.expect(200, "", "POST", platformPath+"/stores/"+planShopB+"/plan/grants", "root",
			fmt.Sprintf(`{"plan_code":"pro","plan_version":2,"ends_at":%q,"reason":"x","confirm":true}`, planTime(day)), "Idempotency-Key", "published")
	})
}

func TestPlanRequestQueue(t *testing.T) {
	w := newPlanWorld(t)
	w.operators()
	send := func(user, path string) string {
		t.Helper()
		return w.expect(201, "", "POST", path+"/requests", user, planBody("pro", 1, "Izoh matni"), "Idempotency-Key", "queue")["id"].(string)
	}
	list := func(query string) map[string]any {
		t.Helper()
		return w.expect(200, "", "GET", platformPath+"/plan-requests"+query, "root", "")
	}
	ids := func(out map[string]any) (found []string) {
		for _, x := range out["items"].([]any) {
			found = append(found, x.(map[string]any)["id"].(string))
		}
		return found
	}
	if out := list(""); len(out["items"].([]any)) != 0 || out["next_cursor"] != nil {
		t.Fatal(out)
	}
	a, b := send("owner-a", planPath), send("owner-b", planPathB)
	out := list("")
	if got := ids(out); fmt.Sprint(got) != fmt.Sprint([]string{b, a}) {
		t.Fatal(got)
	}
	row := out["items"].([]any)[1].(map[string]any)
	if row["store_id"] != planShopA || row["current_plan"] != "free" || row["plan_code"] != "pro" || row["contact_verified"] != false {
		t.Fatal(row)
	}
	// The list has no contact and no note. Only one opened request has them.
	if text := fmt.Sprint(out); strings.Contains(text, "901234567") || strings.Contains(text, "Izoh matni") {
		t.Fatal(text)
	}
	if one := w.expect(200, "", "GET", platformPath+"/plan-requests/"+a, "root", ""); !strings.Contains(fmt.Sprint(one["contact"]), "901234567") || one["note"] != "Izoh matni" || one["requester"] != "plan-a@example.org" {
		t.Fatal(one)
	}
	page := list("?limit=1")
	if fmt.Sprint(ids(page)) != fmt.Sprint([]string{b}) || page["next_cursor"] != b {
		t.Fatal(page)
	}
	if next := list("?limit=1&cursor=" + b); fmt.Sprint(ids(next)) != fmt.Sprint([]string{a}) || next["next_cursor"] != nil {
		t.Fatal(next)
	}

	w.expect(200, "", "POST", operatorPath+"/requests/"+a+"/status", "root", `{"version":1,"status":"rejected","reason":"Javob yo‘q"}`)
	for query, want := range map[string]string{"": b, "?status=submitted": b, "?status=rejected": a, "?status=contacting": ""} {
		if got := strings.Join(ids(list(query)), ","); got != want {
			t.Errorf("%s: %s", query, got)
		}
	}
	if one := w.expect(200, "", "GET", platformPath+"/plan-requests/"+a, "root", ""); one["reason"] != "Javob yo‘q" || one["decided_by"] != "plan-root@example.org" {
		t.Fatal(one)
	}

	// A day starts at midnight in Tashkent, five hours before UTC.
	w.exec("ALTER TABLE tezroq.plan_requests DISABLE TRIGGER guard")
	w.exec("UPDATE tezroq.plan_requests SET created_at='2026-01-31T18:30:00Z' WHERE id=$1", a)
	w.exec("UPDATE tezroq.plan_requests SET created_at='2026-01-31T19:30:00Z' WHERE id=$1", b)
	w.exec("ALTER TABLE tezroq.plan_requests ENABLE TRIGGER guard")
	for query, want := range map[string]string{"&from=2026-02-01": b, "&to=2026-01-31": a, "&from=2026-01-31&to=2026-02-01": b + "," + a, "&from=2026-02-02": ""} {
		if got := strings.Join(ids(list("?status=all"+query)), ","); got != want {
			t.Errorf("%s: %s", query, got)
		}
	}
	for _, query := range []string{"?status=paid", "?from=yesterday", "?to=2026-02-30", "?limit=0", "?limit=101", "?limit=x", "?cursor=x", "?cursor=" + planOwnerA} {
		w.expect(422, "INVALID_FIELD", "GET", platformPath+"/plan-requests"+query, "root", "")
	}
	w.expect(404, "NOT_FOUND", "GET", platformPath+"/plan-requests/"+planOwnerA, "root", "")
}
