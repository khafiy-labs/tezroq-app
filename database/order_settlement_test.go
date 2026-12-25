package database

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

func receiptBody(amount, method, reference string) string {
	return fmt.Sprintf(`{"amount_minor":%q,"currency":"UZS","method":%q,"reference":%q,"confirmed":true}`, amount, method, reference)
}

func (o *stagedOrder) settle(user, amount, key string) (int, map[string]any) {
	return o.call("POST", o.orders()+"/"+o.id+"/payments/completion", user, receiptBody(amount, "cash", key), "Idempotency-Key", key)
}

func (o *stagedOrder) settled(amount, key, remaining string, completed bool) string {
	o.t.Helper()
	status, out := o.settle("owner-a", amount, key)
	if status != 200 || out["remaining_minor"] != remaining || out["completed"] != completed {
		o.t.Fatalf("%s %s: %d %v, want %s %v", key, amount, status, out, remaining, completed)
	}
	return out["payment_id"].(string)
}

func (o *stagedOrder) refused(want int, user, amount, key string) {
	o.t.Helper()
	if status, out := o.settle(user, amount, key); status != want {
		o.t.Fatalf("%s %s: %d %v, want %d", key, amount, status, out, want)
	}
}

// waits compares payment_action of the page and of the list.
func (o *stagedOrder) waits(user string, want any) map[string]any {
	o.t.Helper()
	page := o.expect(200, "", "GET", o.orders()+"/"+o.id, user, "")
	if got, ok := page["payment_action"]; !ok || got != want {
		o.t.Fatalf("the page has %v, want %v", got, want)
	}
	for _, x := range o.expect(200, "", "GET", o.orders(), user, "")["orders"].([]any) {
		if row := x.(map[string]any); row["order_id"] == o.id && row["payment_action"] != want {
			o.t.Fatalf("the list has %v, want %v", row["payment_action"], want)
		}
	}
	return page
}

func (o *stagedOrder) receipts(want int) {
	o.t.Helper()
	o.count(want, "SELECT count(*) FROM tezroq.payments WHERE order_id=$1", o.id)
	o.count(want, "SELECT count(*) FROM tezroq.outbox WHERE order_id=$1 AND kind='payment.recorded.v1'", o.id)
	o.count(want, "SELECT count(*) FROM tezroq.journal_entries WHERE order_id=$1 AND kind='receipt'", o.id)
}

func (o *stagedOrder) completions(want int) {
	o.t.Helper()
	o.count(want, "SELECT count(*) FROM tezroq.order_history WHERE order_id=$1 AND status='completed' AND previous_status='ready'", o.id)
	o.handovers(1)
}

// agrees compares the daily report with the expected numbers. The report itself
// compares the journal with the receipts and the handovers.
func (w *planShop) agrees(sales, receipts string, payments, completed int) {
	w.t.Helper()
	day := w.id("SELECT (now() AT TIME ZONE time_zone)::date::text FROM tezroq.stores WHERE id=$1", planShopA)
	out := w.expect(200, "", "GET", "/api/v1/stores/"+planShopA+"/reports/sales?day="+day, "owner-a", "")
	if out["sales_minor"] != sales || out["receipts_minor"] != receipts || out["payment_count"] != float64(payments) || out["completed_orders"] != float64(completed) || out["journal_warning"] != false {
		w.t.Fatal(out)
	}
}

func (w *planShop) handed(telegram string) *stagedOrder {
	w.t.Helper()
	o := w.staged(telegram)
	o.take("confirmed")
	o.take("ready")
	o.take("handed_over")
	return o
}

func TestSettlementFullCash(t *testing.T) {
	w := newPlanShop(t)
	o := w.staged("8801")
	// Another step comes first, so the page does not ask for the money, and the
	// server refuses the receipt that would complete the order.
	for _, step := range []string{"confirmed", "ready", "handed_over"} {
		o.waits("owner-a", nil)
		o.refused(409, "owner-a", "100000", "early")
		o.take(step)
	}
	o.waits("owner-a", "complete")
	o.receipts(0)

	// The system records money only after an explicit confirmation.
	path := o.orders() + "/" + o.id + "/payments/completion"
	good := receiptBody("100000", "cash", "bad")
	for name, body := range map[string]string{
		"not confirmed": strings.Replace(good, "true", "false", 1),
		"no amount":     strings.Replace(good, `"amount_minor":"100000",`, "", 1),
		"zero":          receiptBody("0", "cash", "bad"),
		"method":        receiptBody("100000", "click", "bad"),
		"exception":     strings.Replace(good, `"confirmed"`, `"actual_reason":"x","confirmed"`, 1),
	} {
		if status, out := w.call("POST", path, "owner-a", body, "Idempotency-Key", "bad"); status != 422 {
			t.Fatal(name, status, out)
		}
	}
	if status, _ := w.call("POST", path, "owner-a", good); status != 422 {
		t.Fatal("no key", status)
	}
	o.refused(409, "owner-a", "100001", "over")
	o.waits("owner-a", "complete")
	o.receipts(0)

	// A double click and lost answers repeat one key.
	got := w.race(12, func(int) (int, map[string]any) { return o.settle("owner-a", "100000", "cash") })
	if got["200 "] != 12 {
		t.Fatal(got)
	}
	o.settled("100000", "cash", "0", true)
	page := o.waits("owner-a", nil)
	if page["status"] != "completed" || page["paid_minor"] != "100000" {
		t.Fatal(page)
	}
	// No second ordinary receipt, and the key has one meaning.
	o.refused(409, "owner-a", "100000", "second")
	o.refused(409, "owner-a", "50000", "cash")
	w.expect(409, "CONFLICT", "POST", o.orders()+"/"+o.id+"/payments", "owner-a", receiptBody("100", "cash", "third"), "Idempotency-Key", "third")
	o.receipts(1)
	o.completions(1)

	// Two members press the button at the same time with their own keys.
	other := w.handed("8802")
	got = w.race(12, func(i int) (int, map[string]any) {
		return other.settle([]string{"owner-a", "staff-a"}[i%2], "100000", fmt.Sprintf("race-%d", i))
	})
	if got["200 "] != 1 || got["409 CONFLICT"] != 11 {
		t.Fatal(got)
	}
	other.receipts(1)
	other.completions(1)
	if stock := o.stock(); stock != "998/0" {
		t.Fatal(stock)
	}
	w.agrees("200000", "200000", 2, 2)
}

func TestSettlementPartialAndReturn(t *testing.T) {
	w := newPlanShop(t)
	o := w.handed("8803")
	first := o.settled("40000", "part", "60000", false)
	if again := o.settled("40000", "part", "60000", false); again != first {
		t.Fatal(first, again)
	}
	page := o.waits("owner-a", "complete")
	if sum := page["payment"].(map[string]any); page["status"] != "ready" || sum["status"] != "partial" || sum["due_minor"] != "60000" {
		t.Fatal(page)
	}
	o.receipts(1)
	o.completions(0)
	o.refused(409, "owner-a", "60001", "over")
	status, out := w.call("POST", o.orders()+"/"+o.id+"/payments/completion", "owner-a", receiptBody("60000", "bank", "bank-1"), "Idempotency-Key", "rest")
	if status != 200 || out["completed"] != true {
		t.Fatal(status, out)
	}
	// The answer to the first part was lost, and the client repeats it now.
	if again := o.settled("40000", "part", "0", true); again != first {
		t.Fatal(first, again)
	}
	o.receipts(2)
	o.completions(1)

	// Two units. One comes back before the payment, so the buyer owes the other.
	buyer := w.buyer("8804")
	two := func(revision string) string {
		return fmt.Sprintf(`{"lines":[{"variant_id":%q,"quantity":"2"}],"name":"Ali","phone":"901112233"%s,"pricing_revision":%q}`, w.variant, options(planShopA, "cash", "pickup"), revision)
	}
	_, preview := w.shop(buyer, planCheckout+"/preview", "", two(""))
	status, out = w.shop(buyer, planCheckout, "two", two(preview["pricing_revision"].(string)))
	if status != 201 {
		t.Fatal(status, out)
	}
	back := &stagedOrder{w, out["order_id"].(string), 1, buyer}
	for _, step := range []string{"confirmed", "ready", "handed_over"} {
		back.take(step)
	}
	w.expect(200, "", "POST", back.orders()+"/"+back.id+"/returns", "owner-a", `{"line_no":1,"quantity":"1","reason":"Size"}`, "Idempotency-Key", "return")
	if page := back.waits("owner-a", "complete"); page["payment"].(map[string]any)["due_minor"] != "100000" {
		t.Fatal(page)
	}
	back.refused(409, "owner-a", "200000", "full")
	back.settled("100000", "net", "0", true)
	back.receipts(1)
	back.completions(1)
	w.agrees("300000", "200000", 3, 2)
}

func TestSettlementKeepsTheReceipt(t *testing.T) {
	w := newPlanShop(t)
	good := w.router
	broken := chi.NewRouter()
	broken.Use(middleware.RequestID)
	fail := errors.New("the completion fails")
	cart.Register(broken, store.Handler{DB: w.api, Origin: origin}, func(_ context.Context, _ pgx.Tx, _, _, _, _, status string) error {
		if status == "completed" {
			return fail
		}
		return nil
	})
	o := w.handed("8805")
	w.router = broken
	receipt := o.settled("100000", "cash", "0", false)
	if again := o.settled("100000", "cash", "0", false); again != receipt {
		t.Fatal(receipt, again)
	}
	w.router = good
	page := o.waits("owner-a", nil)
	if next := fmt.Sprint(page["next_actions"]); page["status"] != "ready" || page["paid_minor"] != "100000" || next != "[completed]" {
		t.Fatal(page)
	}
	o.receipts(1)
	o.completions(0)

	// Another member adds a note, so the order has a new version. The repeated
	// request completes the order and records no money.
	w.expect(200, "", "POST", o.orders()+"/"+o.id+"/transitions", "staff-a", fmt.Sprintf(`{"expected_version":%d,"reason":"Test","note":"Call"}`, o.version), "Idempotency-Key", "note")
	got := w.race(6, func(int) (int, map[string]any) { return o.settle("owner-a", "100000", "cash") })
	if got["200 "] != 6 {
		t.Fatal(got)
	}
	if again := o.settled("100000", "cash", "0", true); again != receipt {
		t.Fatal(receipt, again)
	}
	o.receipts(1)
	o.completions(1)

	// The ordinary completion also continues after the failure.
	other := w.handed("8806")
	w.router = broken
	other.settled("100000", "cash-2", "0", false)
	w.router = good
	other.take("completed")
	other.settled("100000", "cash-2", "0", true)
	other.receipts(1)
	other.completions(1)
	w.agrees("200000", "200000", 2, 2)
}

func TestSettlementCourier(t *testing.T) {
	w := newPlanShop(t)
	w.exec("UPDATE tezroq.memberships SET role='courier' WHERE user_id=$1", planStaffA)
	delivered := func(telegram string) *stagedOrder {
		o := w.staged(telegram)
		w.exec("UPDATE tezroq.orders SET recipient_phone='+998901112233' WHERE id=$1", o.id)
		o.take("confirmed")
		o.take("ready")
		return o
	}
	act := func(o *stagedOrder, user, action, extra string) int {
		status, _ := w.call("POST", "/api/v1/stores/"+planShopA+"/deliveries/"+o.id+"/actions", user,
			fmt.Sprintf(`{"expected_version":%d,"action":%q,"reason":"Test"%s}`, o.version, action, extra), "Idempotency-Key", o.id+action+extra)
		if status == 200 {
			o.version++
		}
		return status
	}
	give := func(o *stagedOrder) {
		t.Helper()
		for _, x := range [][2]string{{"assign", fmt.Sprintf(`,"assignee":%q,"cash_authorized":true`, planStaffA)}, {"dispatch", ""}, {"deliver", ""}} {
			// The courier takes the money at the handover, not before it.
			o.refused(409, "owner-a", "100000", "early")
			if status := act(o, "owner-a", x[0], x[1]); status != 200 {
				t.Fatal(x[0], status)
			}
		}
	}

	// The courier took a part. The seller takes the rest and completes the order.
	o := delivered("8807")
	o.waits("owner-a", "record")
	give(o)
	o.refused(403, "staff-a", "100000", "courier")
	if status := act(o, "staff-a", "collect_cash", `,"amount_minor":40000`); status != 200 {
		t.Fatal(status)
	}
	o.waits("owner-a", "complete")
	o.refused(409, "owner-a", "100000", "all")
	o.settled("60000", "rest", "0", true)
	o.version++
	if status := act(o, "staff-a", "collect_cash", `,"amount_minor":60000`); status != 409 {
		t.Fatal(status)
	}
	// The cash desk takes the money of the courier without a new receipt.
	receipt := w.id("SELECT payment_id::text FROM tezroq.courier_cash WHERE order_id=$1", o.id)
	if status := act(o, "owner-a", "settle_cash", fmt.Sprintf(`,"payment_id":%q`, receipt)); status != 200 {
		t.Fatal(status)
	}
	o.receipts(2)
	o.completions(1)

	// The courier took all the money, so the seller only completes the order.
	all := delivered("8808")
	give(all)
	if status := act(all, "staff-a", "collect_cash", `,"amount_minor":100000`); status != 200 {
		t.Fatal(status)
	}
	all.waits("owner-a", nil)
	all.refused(409, "owner-a", "100000", "second")
	all.allowed("completed")
	all.take("completed")
	all.receipts(1)
	all.completions(1)
	w.agrees("200000", "200000", 3, 2)
}

// These orders have no handover fact, and their completion takes the goods from
// the stock. So the money comes first, and the seller then marks the handover.
func TestSettlementWithoutHandoverFact(t *testing.T) {
	w := newPlanShop(t)
	for telegram, sql := range map[string]string{
		"8810": "UPDATE tezroq.orders SET recipient_phone='+998901112233' WHERE id=$1",
		"8811": "DELETE FROM tezroq.pickup_fulfillments WHERE order_id=$1",
	} {
		o := w.staged(telegram)
		o.take("confirmed")
		if telegram == "8810" {
			w.exec(sql, o.id)
		}
		o.take("ready")
		if telegram == "8811" {
			w.exec(sql, o.id)
		}
		o.waits("owner-a", "record")
		o.allowed("cancelled")
		o.refused(409, "owner-a", "100000", "cash-"+telegram)
		o.receipts(0)
		o.pay("40000")
		o.waits("owner-a", "record")
		o.pay("60000")
		o.waits("owner-a", nil)
		o.handovers(0)
		o.allowed("completed", "cancelled")
		o.take("completed")
		o.receipts(2)
		o.completions(1)
	}
	if stock := w.id("SELECT on_hand::int||'/'||reserved::int FROM tezroq.stock_balances WHERE variant_id=$1", w.variant); stock != "998/0" {
		t.Fatal(stock)
	}
	w.agrees("200000", "200000", 4, 2)
}

func TestSettlementPermissions(t *testing.T) {
	w := newPlanShop(t)
	o := w.handed("8809")
	role := func(name string) {
		w.exec("UPDATE tezroq.memberships SET role=$2 WHERE user_id=$1", planStaffA, name)
	}
	payments := o.orders() + "/" + o.id + "/payments"
	actual := strings.Replace(receiptBody("100000", "cash", "actual"), `"confirmed"`, `"actual_reason":"Test","confirmed"`, 1)

	// A seller without finance.record sees no payment action. The server refuses
	// each kind of receipt and keeps the refusal in the audit log.
	role("seller")
	w.exec("INSERT INTO tezroq.member_scopes(organization_id,store_id,user_id,branch_id) VALUES($1,$2,$3,$4)", planOrgA, planShopA, planStaffA, planBranch)
	o.waits("staff-a", nil)
	o.refused(403, "staff-a", "100000", "seller")
	w.expect(403, "FORBIDDEN", "POST", payments, "staff-a", receiptBody("100000", "cash", "seller"), "Idempotency-Key", "seller")
	w.expect(403, "FORBIDDEN", "POST", payments, "staff-a", actual, "Idempotency-Key", "seller")
	w.count(3, "SELECT count(*) FROM tezroq.audit_log WHERE resource='payment_refusal' AND resource_id=$1", o.id)

	// The finance role records money but cannot change the order.
	role("finance")
	o.waits("staff-a", "record")
	o.refused(403, "staff-a", "100000", "finance")
	o.receipts(0)
	w.expect(201, "", "POST", payments, "staff-a", receiptBody("100000", "cash", "finance"), "Idempotency-Key", "finance")
	o.waits("staff-a", nil)
	o.waits("owner-a", nil)
	o.allowed("completed")

	// Another store and an unknown order look the same.
	foreign := receiptBody("100000", "cash", "b")
	for _, path := range []string{payments + "/completion", "/api/v1/stores/" + planShopB + "/orders/" + o.id + "/payments/completion"} {
		if status, out := w.call("POST", path, "owner-b", foreign, "Idempotency-Key", "b"); status != 404 {
			t.Fatal(path, status, out)
		}
	}
	o.receipts(1)
	o.completions(0)
}
