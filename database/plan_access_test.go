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
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/operator"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan/request"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// planWorld is two stores with the latest schema and the seller API.
type planWorld struct {
	t                  *testing.T
	super, api, worker *pgxpool.Pool
	router             chi.Router
	media              *receiptBucket
	mu                 sync.Mutex
	invited            map[string]string
	open               func(string) *pgxpool.Pool
}

var planSessions = map[string][3]string{
	"owner-a": {"plan-a@example.org", planOrgA, planShopA},
	"staff-a": {"plan-staff@example.org", planOrgA, planShopA},
	"owner-b": {"plan-b@example.org", planOrgB, planShopB},
}

func newPlanWorld(t *testing.T) *planWorld {
	t.Helper()
	provider, super, open := planDatabase(t)
	if _, err := provider.Up(t.Context()); err != nil {
		t.Fatal(err)
	}
	planFixture(t, super)
	w := &planWorld{t: t, super: super, api: open(API), worker: open(Worker), router: chi.NewRouter(),
		media: &receiptBucket{data: map[string][]byte{}}, invited: map[string]string{}, open: open}
	w.router.Use(middleware.RequestID)
	stores := store.Handler{DB: w.api, Origin: origin, Media: w.media, Invite: func(to, token string) error {
		w.mu.Lock()
		defer w.mu.Unlock()
		w.invited[to] = token
		return nil
	}}
	stores.Register(w.router)
	request.Register(w.router, stores)
	catalog.Register(w.router, stores)
	operator.Register(w.router, stores, "/admin/", &bot.Service{})
	for name, s := range planSessions {
		sum := sha256.Sum256([]byte(name))
		w.exec("INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email',$2,$3,$4)", sum[:], s[0], s[1], s[2])
	}
	return w
}

// migrator opens the pool of the migration role.
func (w *planWorld) migrator() *pgxpool.Pool { return w.open(Migrator) }

func (w *planWorld) exec(sql string, args ...any) {
	w.t.Helper()
	if _, err := w.super.Exec(w.t.Context(), sql, args...); err != nil {
		w.t.Fatalf("%v\n%s", err, sql)
	}
}

func (w *planWorld) count(want int, sql string, args ...any) {
	w.t.Helper()
	planCount(w.t, w.super, want, sql, args...)
}

func (w *planWorld) mode(metric, mode string) {
	w.t.Helper()
	w.exec("INSERT INTO tezroq.plan_rollout(metric,mode) VALUES($1,$2) ON CONFLICT(metric) DO UPDATE SET mode=$2", metric, mode)
}

// paid replaces the paid grants of store A with one period in relative time.
func (w *planWorld) paid(plan, from, to string, grace bool) {
	w.t.Helper()
	w.exec("ALTER TABLE tezroq.store_plan_grants DISABLE TRIGGER guard")
	w.exec("DELETE FROM tezroq.store_plan_grants WHERE plan_code<>'free'")
	w.exec("ALTER TABLE tezroq.store_plan_grants ENABLE TRIGGER guard")
	if plan != "" {
		w.exec(`INSERT INTO tezroq.store_plan_grants(organization_id,store_id,plan_code,plan_version,starts_at,ends_at,expiry_grace,source,reason,actor_id)
 VALUES($1,$2,$3,1,now()+$4::interval,now()+$5::interval,$6,'operator','Test',$7)`, planOrgA, planShopA, plan, from, to, grace, planOwnerB)
	}
}

func (w *planWorld) override(metric string, amount int) {
	w.t.Helper()
	w.exec(`INSERT INTO tezroq.plan_overrides(organization_id,store_id,metric,amount,ends_at,reason,actor_id)
 VALUES($1,$2,$3,$4,now()+interval '1 day','Test',$5)`, planOrgA, planShopA, metric, amount, planOwnerB)
}

func (w *planWorld) send(method, path, user, body string, header ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Origin", origin)
	req.AddCookie(&http.Cookie{Name: "__Host-session", Value: user})
	for i := 0; i+1 < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	rec := httptest.NewRecorder()
	w.router.ServeHTTP(rec, req)
	return rec
}

func (w *planWorld) call(method, path, user, body string, header ...string) (int, map[string]any) {
	rec := w.send(method, path, user, body, header...)
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func planCode(out map[string]any) string {
	e, _ := out["error"].(map[string]any)
	code, _ := e["code"].(string)
	return code
}

func (w *planWorld) expect(status int, code, method, path, user, body string, header ...string) map[string]any {
	w.t.Helper()
	got, out := w.call(method, path, user, body, header...)
	if got != status || planCode(out) != code {
		w.t.Fatalf("%s %s %s as %s: got %d %v, want %d %s", method, path, body, user, got, out, status, code)
	}
	return out
}

// authorize runs one check of store A as its owner and always rolls back.
func (w *planWorld) authorize(c plan.Check) error {
	rollback := errors.New("rollback")
	err := pgx.BeginFunc(w.t.Context(), w.api, func(tx pgx.Tx) error {
		if err := tenant.Scope(w.t.Context(), tx, planOrgA, planShopA); err != nil {
			return err
		}
		if err := plan.Authorize(w.t.Context(), tx, planOrgA, planShopA, c); err != nil {
			return err
		}
		return rollback
	})
	if errors.Is(err, rollback) {
		return nil
	}
	return err
}

func (w *planWorld) refused(err error, excluded bool, used, limit int64) *plan.Refusal {
	w.t.Helper()
	var r *plan.Refusal
	if !errors.As(err, &r) || r.Excluded != excluded || r.Used != used || r.Limit != limit {
		w.t.Fatalf("got %v %+v, want %d of %d", err, r, used, limit)
	}
	return r
}

var planOwner = &access.Member{Permissions: map[access.Action]access.Scope{access.CatalogWrite: access.ScopeStore,
	access.StaffManage: access.ScopeStore, access.OrderCreate: access.ScopeStore, access.MediaWrite: access.ScopeStore}}

func TestPlanResolver(t *testing.T) {
	w := newPlanWorld(t)
	at := func(moment string) string {
		t.Helper()
		var got string
		err := pgx.BeginFunc(t.Context(), w.api, func(tx pgx.Tx) error {
			if err := tenant.Scope(t.Context(), tx, planOrgA, planShopA); err != nil {
				return err
			}
			return tx.QueryRow(t.Context(), "SELECT plan_code||'/'||coalesce(tezroq.plan_limit('products',now()+$1::interval)::text,'none') FROM tezroq.store_plan(now()+$1::interval)", moment).Scan(&got)
		})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	for _, c := range []struct {
		plan, from, to string
		grace          bool
		moment, want   string
	}{
		{"", "", "", true, "0", "free/50"},
		{"start", "-1 day", "1 day", true, "0", "start/500"},
		{"start", "1 day", "2 days", true, "0", "free/50"},
		{"start", "-30 days", "-71 hours", true, "0", "start/500"},
		{"start", "-30 days", "-72 hours", true, "0", "free/50"},
		{"start", "-30 days", "-1 minute", false, "0", "free/50"},
		{"start", "-30 days", "-30 days", true, "0", "free/50"},
		{"pro", "-1 day", "1 day", true, "95 hours", "pro/2000"},
		{"pro", "-1 day", "1 day", true, "96 hours", "free/50"},
	} {
		w.paid(c.plan, c.from, c.to, c.grace)
		if got := at(c.moment); got != c.want {
			t.Errorf("%+v: got %s", c, got)
		}
	}
	// A new grant is stronger than the 72 hours of the previous one.
	w.paid("pro", "-30 days", "-1 hour", true)
	w.exec(addGrant, planOrgA, planShopA, "start", 1, "-1 hour", "1 day", planOwnerB)
	if got := at("0"); got != "start/500" {
		t.Error(got)
	}
	w.paid("", "", "", true)
	// A store without a grant has the published Free version.
	w.exec("ALTER TABLE tezroq.store_plan_grants DISABLE TRIGGER guard")
	w.exec("DELETE FROM tezroq.store_plan_grants WHERE store_id=$1", planShopA)
	if got := at("0"); got != "free/50" {
		t.Error(got)
	}
	// A metric without a value must not get the ceiling.
	w.exec("INSERT INTO tezroq.plan_metrics(code,kind,ceiling) VALUES('future','limit',99)")
	var unknown, foreign, blank *int64
	if err := pgx.BeginFunc(t.Context(), w.api, func(tx pgx.Tx) error {
		if err := tx.QueryRow(t.Context(), "SELECT tezroq.plan_limit('products',now()),tezroq.plan_used('products',now())").Scan(&blank, &foreign); err != nil {
			return err
		}
		if blank != nil || foreign != nil {
			return errors.New("an answer without a store")
		}
		if err := tenant.Scope(t.Context(), tx, planOrgA, planShopA); err != nil {
			return err
		}
		return tx.QueryRow(t.Context(), "SELECT tezroq.plan_limit('future',now())").Scan(&unknown)
	}); err != nil || unknown != nil {
		t.Error("the future metric has a limit", unknown, err)
	}
}

func TestPlanAccess(t *testing.T) {
	const invitations = "/api/v1/staff/invitations"
	n := 0
	body := func() string { n++; return fmt.Sprintf(`{"email":"courier-%d@example.org","role":"courier"}`, n) }
	capability := func(w *planWorld, user string, want bool) {
		w.t.Helper()
		out := w.expect(200, "", "GET", "/api/v1/stores/"+planShopA+"/effective-config", user, "")
		if got := out["capabilities"].(map[string]any)["staff.invite"]; got != want {
			w.t.Fatalf("capability %v", got)
		}
	}
	w := newPlanWorld(t)
	free := func() {
		w.t.Helper()
		w.exec("UPDATE tezroq.invitations SET revoked_at=now() WHERE revoked_at IS NULL")
	}

	// Off changes nothing for a Free store.
	w.expect(200, "", "POST", invitations, "owner-a", body())
	capability(w, "owner-a", true)
	w.count(0, "SELECT count(*) FROM tezroq.plan_usage")

	w.mode("staff", "shadow")
	w.expect(200, "", "POST", invitations, "owner-a", body())
	w.count(1, "SELECT count(*) FROM tezroq.plan_usage WHERE metric='staff' AND shadow_refused=1 AND store_id=$1", planShopA)
	capability(w, "owner-a", true)

	w.mode("staff", "enforce")
	out := w.expect(403, "FEATURE_NOT_ENTITLED", "POST", invitations, "owner-a", body())
	if d := out["plan"].(map[string]any); d["metric"] != "staff" || d["limit"] != 0.0 || d["reset_at"] != nil || d["allowed_action"] != "request_plan" {
		t.Fatal(d)
	}
	// The screen and the API use the same answer.
	capability(w, "owner-a", false)
	free()

	w.paid("start", "-1 day", "1 day", true)
	capability(w, "owner-a", true)
	// The employee of the fixture has one of the two places.
	w.expect(200, "", "POST", invitations, "owner-a", body())
	out = w.expect(409, "LIMIT_REACHED", "POST", invitations, "owner-a", body())
	if d := out["plan"].(map[string]any); d["used"] != 2.0 || d["limit"] != 2.0 || d["allowed_action"] != "remove_staff" {
		t.Fatal(d)
	}
	free()

	t.Run("forged input", func(t *testing.T) {
		for _, field := range []string{`"plan":"pro"`, `"limit":99`, `"store_id":"` + planShopB + `"`} {
			if status, _ := w.call("POST", invitations, "owner-a", `{"email":"x@example.org","role":"courier",`+field+`}`); status < 400 || status > 499 {
				t.Errorf("%s: %d", field, status)
			}
		}
		w.expect(404, "STORE_NOT_FOUND", "GET", "/api/v1/stores/"+planShopB+"/effective-config", "owner-a", "")
		// The grant of store A does not help store B.
		w.expect(403, "FEATURE_NOT_ENTITLED", "POST", invitations, "owner-b", body())
	})
	t.Run("expiry", func(t *testing.T) {
		w.paid("start", "-30 days", "-71 hours", true)
		w.expect(200, "", "POST", invitations, "owner-a", body())
		free()
		w.paid("start", "-30 days", "-73 hours", true)
		w.expect(403, "FEATURE_NOT_ENTITLED", "POST", invitations, "owner-a", body())
		w.paid("start", "-1 day", "1 day", true)
	})
	t.Run("role and session", func(t *testing.T) {
		w.expect(200, "", "POST", invitations, "staff-a", body())
		free()
		w.exec("UPDATE tezroq.memberships SET role='courier' WHERE user_id=$1", planStaffA)
		w.expect(403, "FORBIDDEN", "POST", invitations, "staff-a", body())
		sum := sha256.Sum256([]byte("staff-a"))
		w.exec("DELETE FROM tezroq.sessions WHERE digest=$1", sum[:])
		if status, _ := w.call("POST", invitations, "staff-a", body()); status != 401 {
			t.Fatal(status)
		}
	})
	t.Run("suspended store", func(t *testing.T) {
		w.exec("UPDATE tezroq.stores SET suspended_at=now(),suspended_reason='Test' WHERE id=$1", planShopA)
		w.expect(403, "STORE_SUSPENDED", "POST", invitations, "owner-a", body())
		if err := w.authorize(plan.Check{Action: plan.AddProduct, Member: planOwner}); !errors.Is(err, plan.ErrSuspended) {
			t.Fatal(err)
		}
		w.exec("UPDATE tezroq.stores SET suspended_at=NULL,suspended_reason=NULL WHERE id=$1", planShopA)
	})
	t.Run("override", func(t *testing.T) {
		w.paid("", "", "", true)
		w.mode("orders", "enforce")
		if err := w.authorize(plan.Check{Action: plan.PlaceOrder, Units: 20}); err != nil {
			t.Fatal(err)
		}
		// Free has five orders above its limit.
		r := w.refused(w.authorize(plan.Check{Action: plan.PlaceOrder, Units: 26}), false, 0, 20)
		tashkent := time.FixedZone("Asia/Tashkent", 5*60*60)
		if r.ResetAt == nil || r.ResetAt.In(tashkent).Day() != 1 || r.ResetAt.In(tashkent).Hour() != 0 || !r.ResetAt.After(time.Now()) {
			t.Fatal(r.ResetAt)
		}
		w.override("orders", 30)
		if err := w.authorize(plan.Check{Action: plan.PlaceOrder, Units: 30}); err != nil {
			t.Fatal(err)
		}
		w.refused(w.authorize(plan.Check{Action: plan.PlaceOrder, Units: 36}), false, 0, 30)
	})
	// A broken resolver gives no paid plan, and stops only an enforced action.
	t.Run("failure", func(t *testing.T) {
		w.exec("ALTER FUNCTION tezroq.plan_limit RENAME TO plan_limit_broken")
		for mode, permitted := range map[string]bool{"off": true, "shadow": true, "enforce": false} {
			w.mode("products", mode)
			if err := w.authorize(plan.Check{Action: plan.AddProduct, Member: planOwner}); (err == nil) != permitted {
				t.Errorf("%s: %v", mode, err)
			}
		}
		w.exec("ALTER FUNCTION tezroq.plan_limit_broken RENAME TO plan_limit")
	})
	// A client can neither write a plan nor its records with the runtime roles.
	for _, pool := range []*pgxpool.Pool{w.api, w.worker} {
		if _, err := pool.Exec(context.Background(), "UPDATE tezroq.plan_usage SET shadow_refused=0"); err == nil {
			t.Error("a runtime role changed the usage")
		}
	}
}
