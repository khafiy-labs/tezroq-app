package database

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/khafiy-labs/tezroq-app/internal/platform/events"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
)

// reconcile runs one pass of the worker and expects this count of new notices.
func (w *planWorld) reconcile(added int) {
	w.t.Helper()
	var before int
	if err := w.super.QueryRow(w.t.Context(), "SELECT count(*) FROM tezroq.plan_notices").Scan(&before); err != nil {
		w.t.Fatal(err)
	}
	if drift, err := plan.Reconcile(w.t.Context(), w.worker); err != nil || drift != 0 {
		w.t.Fatal(drift, err)
	}
	w.count(before+added, "SELECT count(*) FROM tezroq.plan_notices")
	// Each notice has one event with the same identifier and store.
	w.count(before+added, `SELECT count(*) FROM tezroq.plan_notices n JOIN tezroq.outbox o
 ON (o.organization_id,o.store_id,o.id)=(n.organization_id,n.store_id,n.id) AND o.kind='plan.notice.v1'`)
}

func (w *planWorld) forget() {
	w.t.Helper()
	w.exec("DELETE FROM tezroq.plan_notices")
	w.exec("DELETE FROM tezroq.outbox")
}

func TestPlanUsageNotices(t *testing.T) {
	w := newPlanWorld(t)
	now := w.thisMonth()
	last := func(level int) {
		t.Helper()
		w.count(1, "SELECT count(*) FROM (SELECT level FROM tezroq.plan_notices ORDER BY created_at DESC LIMIT 1) n WHERE level=$1", level)
	}
	w.placed(14, now)
	// A limit that stops nothing has no notice.
	w.reconcile(0)
	w.mode("orders", "shadow")
	w.reconcile(0)
	w.mode("orders", "enforce")
	w.reconcile(1)
	last(70)
	w.reconcile(0)
	w.placed(4, now)
	w.reconcile(1)
	last(90)
	w.placed(2, now)
	// Two workers find the same state at the same time.
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			if _, err := plan.Reconcile(t.Context(), w.worker); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	w.count(3, "SELECT count(*) FROM tezroq.plan_notices WHERE store_id=$1", planShopA)
	last(100)
	// A lower usage does not repeat a lower level.
	w.exec("ALTER TABLE tezroq.order_history DISABLE TRIGGER USER")
	w.exec("DELETE FROM tezroq.order_history WHERE order_id IN (SELECT order_id FROM tezroq.order_history LIMIT 5)")
	w.exec("ALTER TABLE tezroq.order_history ENABLE TRIGGER USER")
	w.reconcile(0)
	w.placed(5, now)
	w.reconcile(0)
	// A new limit is a new subject.
	w.override("orders", 22)
	w.reconcile(1)
	last(90)
	// A stopped worker sends the present level once and not each missed level.
	w.mode("products", "enforce")
	w.goods(50, w.category(planOrgA, planShopA, "Notice"))
	w.reconcile(1)
	last(100)
	w.count(0, "SELECT count(*) FROM tezroq.plan_notices WHERE store_id=$1", planShopB)
	// The next month starts with new notices.
	w.exec("UPDATE tezroq.plan_notices SET subject=replace(subject,tezroq.plan_month(now())::text,'2020-01-01')")
	w.reconcile(2)
	// A suspended store gets no notice.
	w.forget()
	w.exec("UPDATE tezroq.stores SET suspended_at=now(),suspended_reason='x' WHERE id=$1", planShopA)
	w.reconcile(0)
}

func TestPlanExpiryNotices(t *testing.T) {
	w := newPlanWorld(t)
	levels := func(want string) {
		t.Helper()
		var got string
		if err := w.super.QueryRow(t.Context(), "SELECT coalesce(string_agg(level::text,',' ORDER BY created_at),'') FROM tezroq.plan_notices").Scan(&got); err != nil || got != want {
			t.Fatalf("got %q want %q: %v", got, want, err)
		}
	}
	for _, c := range []struct {
		from, to string
		grace    bool
		level    string
	}{
		{"-30 days", "8 days", true, ""}, {"-30 days", "6 days 23 hours", true, "7"}, {"-30 days", "2 days 23 hours", true, "3"},
		{"-30 days", "23 hours", true, "1"}, {"-30 days", "-1 minute", true, "0"}, {"-30 days", "-71 hours", true, "0"},
		{"-30 days", "-73 hours", true, "-1"},
		// A scheduled end has no 72 hours.
		{"-30 days", "-1 minute", false, "-1"},
		// An old end after a long stop of the worker is no news.
		{"-60 days", "-20 days", true, ""},
		// The owner of a new plan for five days knows its end.
		{"-1 minute", "5 days", true, ""}, {"-3 days", "2 days", true, "3"},
	} {
		w.forget()
		w.paid("pro", c.from, c.to, c.grace)
		w.reconcile(min(len(c.level), 1))
		w.reconcile(0)
		levels(c.level)
	}
	next := func(from, to string) {
		t.Helper()
		if _, err := w.super.Exec(t.Context(), addGrant, planOrgA, planShopA, "start", 1, from, to, planOwnerB); err != nil {
			t.Fatal(err)
		}
	}
	w.forget()
	w.paid("pro", "-30 days", "2 days", true)
	next("3 days", "30 days")
	w.reconcile(0)
	// Free limits apply between the two plans.
	w.paid("pro", "-30 days", "2 days", true)
	next("9 days", "30 days")
	w.reconcile(1)
	// An extension makes the old notice untrue, and its new end has new notices.
	w.count(1, "SELECT count(*) FROM tezroq.plan_notices n, tezroq.plan_notice(n.id)")
	w.exec("UPDATE tezroq.store_plan_grants SET ends_at=ends_at+interval '3 days',change_reason='x',version=version+1 WHERE plan_code='pro'")
	w.count(0, "SELECT count(*) FROM tezroq.plan_notices n, tezroq.plan_notice(n.id)")
	w.reconcile(1)
	levels("3,7")
}

func TestPlanNoticeDelivery(t *testing.T) {
	w := newPlanWorld(t)
	w.operators()
	if err := Migrate(t.Context(), w.migrator()); err != nil {
		t.Fatal(err)
	}
	type mail struct{ to, body string }
	var mu sync.Mutex
	var sent []mail
	broken := map[string]bool{"plan-root@example.org": true}
	ctx, stop := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() {
		done <- events.Run(ctx, w.worker, "", func(to, _, body string) error {
			mu.Lock()
			defer mu.Unlock()
			if broken[to] {
				return errors.New("mail server")
			}
			sent = append(sent, mail{to, body})
			return nil
		})
	}()
	defer func() {
		stop()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	wait := func(sql string, args ...any) {
		t.Helper()
		for range 200 {
			var ok bool
			if err := w.super.QueryRow(t.Context(), sql, args...).Scan(&ok); err != nil {
				t.Fatal(err)
			}
			if ok {
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatal("timeout: " + sql)
	}
	settled := func() {
		t.Helper()
		wait(`SELECT NOT EXISTS(SELECT FROM tezroq.outbox o LEFT JOIN tezroq.inbox i ON i.event_id=o.id WHERE i.completed_at IS NULL)`)
	}
	take := func() []mail {
		mu.Lock()
		defer mu.Unlock()
		out := sent
		sent = nil
		return out
	}

	// The first try fails. The retry sends one message to the operator only.
	w.expect(201, "", "POST", planPath+"/requests", "owner-a", planBody("pro", 1, "Izoh matni"), "Idempotency-Key", "k")
	wait("SELECT EXISTS(SELECT FROM jobs.river_job WHERE state='retryable')")
	mu.Lock()
	broken = nil
	mu.Unlock()
	w.exec("UPDATE jobs.river_job SET state='available',scheduled_at=now() WHERE state='retryable'")
	settled()
	got := take()
	if len(got) != 1 || got[0].to != "plan-root@example.org" || !strings.Contains(got[0].body, "Pro tarifini so‘radi") {
		t.Fatal(got)
	}
	if text := fmt.Sprint(got); strings.Contains(text, "901234567") || strings.Contains(text, "Izoh") {
		t.Fatal("the message has the contact or the note")
	}
	// A second job for the same event sends nothing.
	w.exec("UPDATE tezroq.inbox SET completed_at=NULL")
	w.exec("UPDATE tezroq.outbox SET dispatched_at=NULL")
	settled()
	if got := take(); len(got) != 0 {
		t.Fatal(got)
	}

	// Only the present owner of the store gets the notice.
	w.exec("UPDATE tezroq.stores SET locale='ru' WHERE id=$1", planShopA)
	w.paid("pro", "-30 days", "20 hours", true)
	w.reconcile(1)
	settled()
	if got := take(); len(got) != 1 || got[0].to != "plan-a@example.org" || !strings.Contains(got[0].body, "Тариф Pro закончится") {
		t.Fatal(got)
	}
	// The owner turned the email off.
	w.forgetDelivery()
	w.exec("INSERT INTO tezroq.notification_preferences(organization_id,store_id,user_id,email) VALUES($1,$2,$3,false)", planOrgA, planShopA, planOwnerA)
	w.reconcile(1)
	settled()
	if got := take(); len(got) != 0 {
		t.Fatal(got)
	}
	// A former owner and a former operator get nothing.
	w.forgetDelivery()
	w.exec("DELETE FROM tezroq.notification_preferences")
	w.exec("INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES($1,$2,$3,'owner')", planOrgA, planShopA, planOwnerB)
	w.exec("UPDATE tezroq.memberships SET role='admin' WHERE user_id=$1", planOwnerA)
	w.exec("SELECT tezroq.allow_plan_operator('plan-root@example.org',false)")
	w.reconcile(1)
	w.expect(201, "", "POST", planPathB+"/requests", "owner-b", planBody("pro", 1, ""), "Idempotency-Key", "k")
	settled()
	if got := take(); len(got) != 1 || got[0].to != "plan-b@example.org" || !strings.Contains(got[0].body, "Тариф Pro") {
		t.Fatal(got)
	}
	// A pass that rolls back leaves neither a notice nor an event.
	w.forgetDelivery()
	tx, err := w.worker.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(t.Context(), "SELECT tezroq.note_plan_state($1,$2)", planOrgA, planShopA); err != nil {
		t.Fatal(err)
	}
	if err := tx.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	w.count(0, "SELECT count(*) FROM tezroq.plan_notices")
	w.count(0, "SELECT count(*) FROM tezroq.outbox")
}

func (w *planWorld) forgetDelivery() {
	w.t.Helper()
	w.exec("DELETE FROM tezroq.deliveries_log")
	w.exec("DELETE FROM tezroq.inbox")
	w.forget()
}

func TestPlanStats(t *testing.T) {
	w := newPlanWorld(t)
	w.operators()
	stats := func() map[string]any {
		t.Helper()
		return w.expect(200, "", "GET", platformPath+"/plan-stats", "root", "")
	}
	pro := func(out map[string]any) map[string]any { return out["plans"].([]any)[2].(map[string]any) }
	for user, want := range map[string]string{"owner-a": "404NOT_FOUND", "support": "403FORBIDDEN"} {
		if status, out := w.call("GET", platformPath+"/plan-stats", user, ""); fmt.Sprint(status, planCode(out)) != want {
			t.Error(user, status, out)
		}
	}
	w.paid("pro", "-1 day", "30 days", true)
	if p := pro(stats()); p["stores"] != 1.0 || p["granted"] != 1.0 || p["trials"] != 0.0 || p["nominal_minor"] != 14900000.0 {
		t.Fatal(p)
	}
	// Neither the 72 hours nor a trial has a price.
	w.paid("pro", "-30 days", "-1 hour", true)
	if p := pro(stats()); p["stores"] != 1.0 || p["granted"] != 0.0 || p["nominal_minor"] != 0.0 {
		t.Fatal(p)
	}
	w.paid("", "", "", true)
	w.exec(`INSERT INTO tezroq.store_plan_grants(organization_id,store_id,plan_code,plan_version,ends_at,trial,source,reason,actor_id)
 VALUES($1,$2,'pro',1,now()+interval '9 days',true,'operator','Test',$3)`, planOrgA, planShopA, planOwnerB)
	if p := pro(stats()); p["trials"] != 1.0 || p["granted"] != 0.0 || p["nominal_minor"] != 0.0 {
		t.Fatal(p)
	}
	w.exec(`INSERT INTO tezroq.support_access(organization_id,store_id,user_id,opened_at,expires_at,closed_at)
 VALUES($1,$2,$3,now()-interval '3 hours',now()-interval '2 hours',now()-interval '150 minutes')`, planOrgA, planShopA, planRoot)
	w.exec(`INSERT INTO tezroq.plan_usage(organization_id,store_id,metric,period,shadow_refused) VALUES($1,$2,'orders',tezroq.plan_month(now()),4),($1,$2,'orders','2020-01-01',9)`, planOrgA, planShopA)
	out := stats()
	if out["support_minutes"] != 30.0 || out["drift"] != 0.0 {
		t.Fatal(out)
	}
	for _, x := range out["limits"].([]any) {
		if l := x.(map[string]any); l["metric"] == "orders" && (l["refused"] != 4.0 || l["mode"] != "off") {
			t.Fatal(l)
		}
	}
	// The numbers have no store, no person and no contact.
	if text := fmt.Sprint(out); strings.Contains(text, planShopA) || strings.Contains(text, "example.org") {
		t.Fatal(text)
	}

	// A correction without an order and a store without Free are a discrepancy.
	w.exec(`INSERT INTO tezroq.plan_usage_events(organization_id,store_id,metric,period,kind,source_id,delta,reason,actor_id)
 VALUES($1,$2,'orders',tezroq.plan_month(now()),'reversal',gen_random_uuid(),-1,'x',$3)`, planOrgA, planShopA, planRoot)
	if drift, err := plan.Reconcile(t.Context(), w.worker); err != nil || drift != 1 {
		t.Fatal(drift, err)
	}
	w.exec("ALTER TABLE tezroq.store_plan_grants DISABLE TRIGGER guard")
	w.exec("DELETE FROM tezroq.store_plan_grants WHERE store_id=$1", planShopB)
	w.exec("ALTER TABLE tezroq.store_plan_grants ENABLE TRIGGER guard")
	if drift, err := plan.Reconcile(t.Context(), w.worker); err != nil || drift != 2 {
		t.Fatal(drift, err)
	}
}

func TestPlanContactRetention(t *testing.T) {
	w := newPlanWorld(t)
	w.operators()
	r := w.expect(201, "", "POST", planPath+"/requests", "owner-a", planBody("pro", 1, "Izoh"), "Idempotency-Key", "k")
	closeAt := func(age string) {
		t.Helper()
		w.exec("ALTER TABLE tezroq.plan_requests DISABLE TRIGGER guard")
		w.exec("UPDATE tezroq.plan_requests SET status='cancelled',closed_at=now()-$1::interval WHERE id=$2", age, r["id"])
		w.exec("ALTER TABLE tezroq.plan_requests ENABLE TRIGGER guard")
	}
	kept := func(want int) {
		t.Helper()
		w.reconcile(0)
		w.count(want, "SELECT count(*) FROM tezroq.plan_requests WHERE contact IS NOT NULL AND note IS NOT NULL")
	}
	kept(1)
	closeAt("179 days")
	kept(1)
	closeAt("181 days")
	kept(0)
	w.count(1, "SELECT count(*) FROM tezroq.plan_requests WHERE status='cancelled' AND contact IS NULL AND note IS NULL")
	if one := w.expect(200, "", "GET", platformPath+"/plan-requests/"+r["id"].(string), "root", ""); one["contact"] != nil || one["status"] != "cancelled" {
		t.Fatal(one)
	}
	w.count(1, "SELECT count(*) FROM tezroq.audit_log WHERE resource='plan_requests' AND resource_id=$1", r["id"])
	// The API cannot start the work of the worker.
	for _, sql := range []string{"SELECT tezroq.expire_plan_contacts()", "SELECT tezroq.plan_notice_stores()", "SELECT * FROM tezroq.plan_notice_targets(gen_random_uuid())",
		"SELECT tezroq.note_plan_state('" + planOrgA + "','" + planShopA + "')", "SELECT * FROM tezroq.plan_notices"} {
		_, err := w.api.Exec(t.Context(), sql)
		planRefused(t, err, "42501", "")
	}
}
