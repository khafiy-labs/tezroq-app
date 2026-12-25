package database

import (
	"fmt"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/modules/quote"
)

// stagedOrder drives one order through the seller API.
type stagedOrder struct {
	*planShop
	id      string
	version int
	buyer   []string
}

func (w *planShop) orders() string { return "/api/v1/stores/" + planShopA + "/orders" }

func (w *planShop) staged(telegram string) *stagedOrder {
	w.t.Helper()
	buyer := w.buyer(telegram)
	status, out := w.shop(buyer, planCheckout, "order", w.basket(buyer))
	if status != 201 {
		w.t.Fatal(status, out)
	}
	return &stagedOrder{w, out["order_id"].(string), 1, buyer}
}

func (o *stagedOrder) move(to, key string) (int, map[string]any) {
	return o.call("POST", o.orders()+"/"+o.id+"/transitions", "owner-a",
		fmt.Sprintf(`{"expected_version":%d,"status":%q,"reason":"Test"}`, o.version, to), "Idempotency-Key", key)
}

func (o *stagedOrder) take(to string) {
	o.t.Helper()
	if status, out := o.move(to, o.id+to); status != 200 {
		o.t.Fatalf("%s: %d %v", to, status, out)
	}
	o.version++
}

// allowed compares next_actions with want in the page and in the list. The API
// must refuse each other step.
func (o *stagedOrder) allowed(want ...string) map[string]any {
	o.t.Helper()
	if want == nil {
		want = []string{}
	}
	names := func(row map[string]any) []string {
		out := []string{}
		for _, x := range row["next_actions"].([]any) {
			out = append(out, x.(string))
		}
		return out
	}
	page := o.expect(200, "", "GET", o.orders()+"/"+o.id, "owner-a", "")
	if got := names(page); !reflect.DeepEqual(got, want) {
		o.t.Fatalf("the page allows %v, want %v", got, want)
	}
	for _, x := range o.expect(200, "", "GET", o.orders(), "owner-a", "")["orders"].([]any) {
		row := x.(map[string]any)
		if row["order_id"] == o.id && (!reflect.DeepEqual(names(row), want) || row["handed_over_at"] != page["handed_over_at"]) {
			o.t.Fatalf("the list has %v, want %v", row, want)
		}
	}
	for _, to := range []string{"confirmed", "processing", "ready", "handed_over", "completed", "cancelled"} {
		if slices.Contains(want, to) {
			continue
		}
		if status, out := o.move(to, "refused-"+to); status != 409 {
			o.t.Fatalf("%s is not in %v: %d %v", to, want, status, out)
		}
	}
	return page
}

func (o *stagedOrder) pay(amount string) {
	o.t.Helper()
	o.expect(201, "", "POST", o.orders()+"/"+o.id+"/payments", "owner-a",
		fmt.Sprintf(`{"amount_minor":%q,"currency":"UZS","method":"cash","reference":%q,"confirmed":true}`, amount, o.id+amount), "Idempotency-Key", o.id+amount)
}

func (o *stagedOrder) stock() string {
	o.t.Helper()
	return o.planWorld.id("SELECT on_hand::int||'/'||reserved::int FROM tezroq.stock_balances WHERE variant_id=$1", o.variant)
}

func (o *stagedOrder) handovers(want int) {
	o.t.Helper()
	o.count(want, `SELECT count(*) FROM tezroq.stock_movements m JOIN tezroq.reservation_items i ON m.request_key='order/'||i.movement_id::text
 JOIN tezroq.orders o ON o.reservation_id=i.reservation_id WHERE o.id=$1 AND m.kind='handover'`, o.id)
}

func TestOrderStagesReadyStock(t *testing.T) {
	w := newPlanShop(t)
	o := w.staged("8701")
	o.allowed("confirmed", "cancelled")
	o.take("confirmed")
	// Ready stock skips the preparation. The seller can still select it.
	if page := o.allowed("ready", "processing", "cancelled"); page["quick_ready"] != true {
		t.Fatal(page)
	}
	o.take("ready")
	if page := o.allowed("handed_over", "cancelled"); page["handed_over_at"] != nil {
		t.Fatal(page)
	}
	if stock := o.stock(); stock != "1000/1" {
		t.Fatal(stock)
	}

	// Parallel requests with their own keys and repeated requests with one key.
	got := w.race(12, func(i int) (int, map[string]any) { return o.move("handed_over", fmt.Sprintf("race-%d", i/2)) })
	if got["200 "] != 2 || len(got) != 2 {
		t.Fatal(got)
	}
	o.version++
	o.handovers(1)
	if stock := o.stock(); stock != "999/0" {
		t.Fatal(stock)
	}
	page := o.allowed()
	if page["handed_over_at"] == nil || page["status"] != "ready" {
		t.Fatal(page)
	}
	mine := w.expect(200, "", "GET", "/api/v1/shop/plan-a/me/orders/"+o.id, o.buyer[0], "", "X-Telegram-User", o.buyer[1])
	list := w.expect(200, "", "GET", "/api/v1/shop/plan-a/me/orders", o.buyer[0], "", "X-Telegram-User", o.buyer[1])
	if first := list["items"].([]any)[0].(map[string]any); mine["handed_over_at"] == nil || first["handed_over_at"] != mine["handed_over_at"] || mine["quick_ready"] != true || mine["next_actions"] != nil {
		t.Fatal(mine, first)
	}

	// A part of the money does not complete the order. The full sum does.
	o.pay("40000")
	o.allowed()
	o.pay("60000")
	o.allowed("completed")
	if got := w.race(6, func(int) (int, map[string]any) { return o.move("completed", "done") }); got["200 "] != 6 {
		t.Fatal(got)
	}
	o.version++
	o.allowed()
	o.handovers(1)
	if stock := o.stock(); stock != "999/0" {
		t.Fatal(stock)
	}
	// Each change of the order reaches the open pages once.
	w.count(4, "SELECT count(*) FROM tezroq.outbox WHERE order_id=$1 AND kind='order.updated.v1'", o.id)

	// A member without order.update gets no step.
	w.exec("UPDATE tezroq.memberships SET role='finance' WHERE user_id=$1", planStaffA)
	other := w.staged("8702")
	if row := w.expect(200, "", "GET", w.orders()+"/"+other.id, "staff-a", ""); len(row["next_actions"].([]any)) != 0 {
		t.Fatal(row)
	}
	// The preparation path stays open. A line without stock closes the short path.
	other.take("confirmed")
	w.exec(`INSERT INTO tezroq.order_items SELECT (jsonb_populate_record(i,jsonb_build_object('line_no',2,'variant_id',gen_random_uuid(),'name','To order'))).* FROM tezroq.order_items i WHERE i.order_id=$1`, other.id)
	if page := other.allowed("processing", "cancelled"); page["quick_ready"] != false {
		t.Fatal(page)
	}
	other.take("processing")
	other.allowed("ready", "cancelled")
	other.take("ready")
	other.take("cancelled")
	other.allowed()
	other.handovers(0)
}

func TestOrderStagesCourier(t *testing.T) {
	w := newPlanShop(t)
	o := w.staged("8703")
	w.exec("UPDATE tezroq.memberships SET role='courier' WHERE user_id=$1", planStaffA)
	w.exec("UPDATE tezroq.orders SET recipient_phone='+998901112233' WHERE id=$1", o.id)
	o.take("confirmed")
	o.take("ready")
	act := func(key, action, extra string) (int, map[string]any) {
		return w.call("POST", "/api/v1/stores/"+planShopA+"/deliveries/"+o.id+"/actions", "owner-a",
			fmt.Sprintf(`{"expected_version":%d,"action":%q,"reason":"Test"%s}`, o.version, action, extra), "Idempotency-Key", key)
	}
	must := func(action, extra string) {
		t.Helper()
		if status, out := act(action, action, extra); status != 200 {
			t.Fatal(action, status, out)
		}
		o.version++
	}
	must("assign", fmt.Sprintf(`,"assignee":%q,"cash_authorized":true`, planStaffA))
	o.allowed("cancelled")
	got := w.race(12, func(i int) (int, map[string]any) { return act(fmt.Sprintf("race-%d", i/2), "dispatch", "") })
	if got["200 "] != 2 || len(got) != 2 {
		t.Fatal(got)
	}
	o.version++
	if page := o.allowed(); page["handed_over_at"] != nil {
		t.Fatal("the courier has the order, not the buyer", page)
	}
	must("deliver", "")
	if page := o.allowed(); page["handed_over_at"] == nil {
		t.Fatal(page)
	}
	o.pay("100000")
	o.allowed("completed")
	o.take("completed")
	o.handovers(1)
	if stock := o.stock(); stock != "999/0" {
		t.Fatal(stock)
	}
}

func TestOrderStagesMadeToOrder(t *testing.T) {
	w := newPlanShop(t)
	openForQuotes(t, w.conn(), planOrgA, planShopA, planOwnerA)
	svc := quote.Service{Organization: planOrgA, Store: planShopA, Actor: planOwnerA}
	run := func(fn func(tx pgx.Tx) error) {
		t.Helper()
		if err := pgx.BeginFunc(t.Context(), w.api, fn); err != nil {
			t.Fatal(err)
		}
	}
	o := &stagedOrder{planShop: w, version: 1}
	run(func(tx pgx.Tx) error {
		id, err := svc.Request(t.Context(), tx, planWarehouse, "+998901112233", "Table")
		if err == nil {
			_, err = svc.Quote(t.Context(), tx, id, 0, quote.Offer{Total: 100000, AdvancePercent: 50, ValidUntil: time.Now().Add(time.Hour)})
		}
		if err == nil {
			o.id, err = svc.Accept(t.Context(), tx, id, 1)
		}
		return err
	})
	// The advance comes first. Then the order keeps its preparation stages.
	o.allowed("cancelled")
	o.pay("50000")
	o.allowed("confirmed", "cancelled")
	o.take("confirmed")
	if page := o.allowed("processing", "cancelled"); page["quick_ready"] != false {
		t.Fatal(page)
	}
	task := w.planWorld.id("SELECT id FROM tezroq.production_tasks WHERE order_id=$1", o.id)
	o.take("processing")
	for i, to := range []string{"active", "review", "ready"} {
		o.allowed("cancelled")
		run(func(tx pgx.Tx) error { return svc.Production(t.Context(), tx, task, i+1, to, "") })
	}
	o.allowed("ready", "cancelled")
	o.take("ready")
	w.count(0, "SELECT count(*) FROM tezroq.stock_movements WHERE kind='handover'")
}
