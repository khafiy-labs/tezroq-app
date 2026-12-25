package database

import (
	"crypto/sha256"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Uses synthetic orders and in-process quotes only. No provider credentials,
// no actual network dispatch, no customer data.
func checkExternalCourier(t *testing.T, dsn string) {
	const (
		org         = "10000000-0000-4000-8000-000000168001"
		shop        = "20000000-0000-4000-8000-000000168001"
		other       = "20000000-0000-4000-8000-000000168002"
		owner       = "30000000-0000-4000-8000-000000168001"
		viewer      = "30000000-0000-4000-8000-000000168002"
		branch      = "40000000-0000-4000-8000-000000168001"
		otherBranch = "40000000-0000-4000-8000-000000168002"
		orderA      = "50000000-0000-4000-8000-000000168001"
		orderB      = "50000000-0000-4000-8000-000000168002"
		draft       = "50000000-0000-4000-8000-000000168003"
	)
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	admin, err := pgx.Connect(ctx, dsn)
	must(err)
	defer admin.Close(ctx)
	exec := func(sql string, args ...any) { t.Helper(); must(execOK(admin.Exec(ctx, sql, args...))) }
	u, err := url.Parse(dsn)
	must(err)
	u.User = url.User(API)
	pool, err := Open(ctx, u.String(), API, "2", 2*time.Second)
	must(err)
	defer pool.Close()
	exec(`INSERT INTO tezroq.users(id,email) VALUES($1,'external-owner@example.test'),($2,'external-viewer@example.test')`, owner, viewer)
	exec(`INSERT INTO tezroq.organizations(id,name) VALUES($1,'Sandbox External')`, org)
	exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES($1,$2,'Sandbox External','external168'),($1,$3,'Other External','external168-other')`, org, shop, other)
	exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES($1,$2,$3,'Asosiy'),($1,$4,$5,'Other')`, org, shop, branch, other, otherBranch)
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES($1,$2,$3,'owner'),($1,$4,$3,'owner'),($1,$2,$5,'warehouse')`, org, shop, owner, other, viewer)
	addOrder := func(id, zone, status string) {
		exec(`WITH r AS (INSERT INTO tezroq.reservations(organization_id,store_id,actor_id,batch_hash,expires_at) VALUES($1,$2,$3,sha256($4::text::bytea),now()+interval '1 hour') RETURNING id)
   INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total,status,branch_id,recipient_phone,delivery_zone,delivery_minor,payment_method,payment_snapshot)
   SELECT $1,$2,$4::uuid,$3,$4,sha256($4::text::bytea),r.id,'synthetic','UZS',10000000,$5,$6,'+998900000000',$7,2000000,'cash','{}' FROM r`, org, shop, owner, id, status, branch, zone)
		exec(`INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason,address) VALUES($1,$2,$3,1,$4,$5,'fixture','synthetic location')`, org, shop, id, owner, status)
	}
	addOrder(orderA, "A", "ready")
	addOrder(orderB, "B", "ready")
	addOrder(draft, "A", "draft")
	scope := cart.Scope{OrganizationID: org, StoreID: shop, Currency: "UZS"}
	exp := time.Now().Add(15 * time.Minute)
	tary := func(provider, zone, payer string, fee int64, cod bool) cart.ExternalTariff {
		return cart.ExternalTariff{OrganizationID: org, StoreID: shop, BranchID: branch, Zone: zone, Provider: provider, Payer: payer, FeeMinor: fee, CollectCash: cod, Enabled: true, ExpiresAt: exp}
	}
	s := cart.ExternalSandbox{Scope: scope, Tariffs: []cart.ExternalTariff{tary("yandex", "A", "seller", 1500000, true), tary("regional", "B", "recipient", 2000000, true), tary("regional", "A", "seller", 1000000, false)}}
	offers := func(service cart.ExternalSandbox, actor, order string) (v []cart.ExternalOffer, err error) {
		err = WithinTx(ctx, pool, func(tx pgx.Tx) error { v, err = service.Offers(ctx, tx, actor, order); return err })
		return
	}
	reserve := func(service cart.ExternalSandbox, actor, order, key, quote string) (claim cart.ExternalClaim, send bool, err error) {
		err = WithinTx(ctx, pool, func(tx pgx.Tx) error {
			claim, send, err = service.Reserve(ctx, tx, actor, order, key, quote)
			return err
		})
		return
	}
	observe := func(service cart.ExternalSandbox, order, id, provider, status, ref string) (c cart.ExternalClaim, err error) {
		err = WithinTx(ctx, pool, func(tx pgx.Tx) error {
			c, err = service.Observe(ctx, tx, owner, order, id, provider, status, ref)
			return err
		})
		return
	}
	a, err := offers(s, owner, orderA)
	must(err)
	b, err := offers(s, owner, orderB)
	must(err)
	if len(a) != 1 || a[0].Provider != "yandex" || !a[0].CollectCash || len(b) != 1 || b[0].Provider != "regional" || b[0].RequiresAgreement {
		t.Fatalf("wrong zone, COD or payer: %+v %+v", a, b)
	}
	if _, _, err = reserve(s, owner, orderA, "forged", b[0].ID); !errors.Is(err, cart.ErrExternalStale) {
		t.Fatal(err)
	}
	if _, err = offers(s, viewer, orderA); !errors.Is(err, cart.ErrForbidden) {
		t.Fatal("viewer", err)
	}
	wrong := s
	wrong.Scope.StoreID = other
	if _, err = offers(wrong, owner, orderA); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal("cross store", err)
	}
	if v, e := offers(s, owner, draft); e != nil || len(v) != 0 {
		t.Fatal("draft offers", v, e)
	}
	// Quote expires or changes. Recipient's confirmed buyer total is immutable.
	changed := s
	changed.Tariffs = append([]cart.ExternalTariff(nil), s.Tariffs...)
	changed.Tariffs[0].FeeMinor = 2500000
	changed.Tariffs[1].FeeMinor = 3000000
	if _, _, err = reserve(changed, owner, orderA, "stale", a[0].ID); !errors.Is(err, cart.ErrExternalStale) {
		t.Fatal("changed quote", err)
	}
	newA, err := offers(changed, owner, orderA)
	must(err)
	if len(newA) != 1 || newA[0].FeeMinor != 2500000 || newA[0].BuyerTotalMinor != 10000000 || newA[0].ProposedBuyerTotalMinor != 10000000 || newA[0].ID == a[0].ID {
		t.Fatal(newA)
	}
	nextB, err := offers(changed, owner, orderB)
	must(err)
	if len(nextB) != 1 || nextB[0].BuyerAgreedMinor != 2000000 || nextB[0].BuyerTotalMinor != 10000000 || nextB[0].ProposedBuyerTotalMinor != 11000000 || !nextB[0].RequiresAgreement {
		t.Fatal(nextB)
	}
	if _, _, err = reserve(changed, owner, orderB, "changed-recipient", nextB[0].ID); !errors.Is(err, cart.ErrExternalAgreement) {
		t.Fatal(err)
	}
	expired := changed
	expired.Tariffs = append([]cart.ExternalTariff(nil), changed.Tariffs...)
	expired.Tariffs[0].ExpiresAt = time.Now().Add(-time.Second)
	if _, _, err = reserve(expired, owner, orderA, "expired", newA[0].ID); !errors.Is(err, cart.ErrExternalStale) {
		t.Fatal(err)
	}
	// Both providers cover zone A in this test. Two operators cannot claim the
	// same order simultaneously and retry after unknown cannot dispatch again.
	changed.Tariffs[2].CollectCash = true
	all, err := offers(changed, owner, orderA)
	must(err)
	if len(all) != 2 {
		t.Fatal(all)
	}
	type result struct {
		claim      cart.ExternalClaim
		send       bool
		err        error
		key, quote string
	}
	ch := make(chan result, 2)
	for i, off := range all {
		go func(i int, off cart.ExternalOffer) {
			key := []string{"claim-a", "claim-b"}[i]
			c, send, e := reserve(changed, owner, orderA, key, off.ID)
			ch <- result{c, send, e, key, off.ID}
		}(i, off)
	}
	var winner result
	sent := 0
	for range 2 {
		r := <-ch
		if r.send && r.err == nil {
			sent++
			winner = r
		} else if !errors.Is(r.err, cart.ErrExternalBusy) {
			t.Fatalf("parallel claim: %+v", r)
		}
	}
	if sent != 1 || winner.claim.Status != "uncertain" {
		t.Fatal(winner, sent)
	}
	claim := winner.claim
	// Read the same safe status through the real seller endpoint: no remote
	// reference and no second internal courier option escapes the guard.
	const cookie = "external-test-owner"
	sum := sha256.Sum256([]byte(cookie))
	exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES($1,'email','external-owner@example.test',$2,$3)`, sum[:], org, shop)
	routes := chi.NewRouter()
	cart.Register(routes, store.Handler{DB: pool, Origin: "https://external.example.test"})
	request := httptest.NewRequest("GET", "/api/v1/stores/"+shop+"/orders/"+orderA, nil)
	request.AddCookie(&http.Cookie{Name: "__Host-session", Value: cookie})
	w := httptest.NewRecorder()
	routes.ServeHTTP(w, request)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"external_delivery_state":"uncertain"`) || strings.Contains(w.Body.String(), `"courier_options"`) || strings.Contains(w.Body.String(), `"remote_ref"`) {
		t.Fatalf("unsafe seller response %d %s", w.Code, w.Body.String())
	}
	replay, send, err := reserve(changed, owner, orderA, winner.key, winner.quote)
	must(err)
	if send || replay.ID != claim.ID {
		t.Fatal("replay sent again", replay)
	}
	if v, e := offers(changed, owner, orderA); e != nil || len(v) != 0 {
		t.Fatal("unknown must hide new options", v, e)
	}
	if _, _, err = reserve(changed, owner, orderA, "second", all[0].ID); !errors.Is(err, cart.ErrExternalBusy) {
		t.Fatal(err)
	}
	// Internal courier and generic cancellation are also fenced by the order lock.
	service := cart.Service{Scope: scope}
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		status, e := service.CourierAction(ctx, tx, owner, "internal-race", orderA, cart.CourierAction{Action: "assign", Assignee: owner, ExpectedVersion: 1, Reason: "fixture"})
		if e != nil || status != 409 {
			t.Fatalf("internal assignment %d %v", status, e)
		}
		status, e = service.TransitionOrder(ctx, tx, owner, "cancel-race", cart.Transition{OrderID: orderA, Status: "cancelled", ExpectedVersion: 1, Reason: "fixture"}, cart.OrderFacts{})
		if e != nil || status != 409 {
			t.Fatalf("cancel %d %v", status, e)
		}
		return nil
	}))
	// Another account cannot settle the claim. Drain stops new sales without
	// hiding the evidence. Only an explicit verified cancellation releases it.
	if _, err = observe(changed, orderA, claim.ID, "other", "booked", "fixture-ref"); !errors.Is(err, cart.ErrExternalUnavailable) {
		t.Fatal(err)
	}
	drain := changed
	drain.Tariffs = append([]cart.ExternalTariff(nil), changed.Tariffs...)
	for i := range drain.Tariffs {
		if drain.Tariffs[i].Provider == claim.Provider {
			drain.Tariffs[i].Enabled = false
		}
	}
	replay, send, err = reserve(drain, owner, orderA, winner.key, winner.quote)
	must(err)
	if send || replay.ID != claim.ID {
		t.Fatal("drain replay", replay)
	}
	booked, err := observe(drain, orderA, claim.ID, claim.Provider, "booked", "fixture-ref")
	must(err)
	if booked.Status != "booked" {
		t.Fatal(booked)
	}
	if _, err = observe(drain, orderA, claim.ID, claim.Provider, "not_booked", ""); !errors.Is(err, cart.ErrExternalBusy) {
		t.Fatal("late contradictory result", err)
	}
	if _, err = observe(drain, orderA, claim.ID, claim.Provider, "cancelled", "wrong-ref"); !errors.Is(err, cart.ErrExternalBusy) {
		t.Fatal(err)
	}
	cancelled, err := observe(drain, orderA, claim.ID, claim.Provider, "cancelled", "fixture-ref")
	must(err)
	if cancelled.Status != "cancelled" {
		t.Fatal(cancelled)
	}
	remaining, err := offers(drain, owner, orderA)
	must(err)
	if len(remaining) != 1 || remaining[0].Provider == claim.Provider {
		t.Fatal(remaining)
	}
	newer, send, err := reserve(drain, owner, orderA, "new-after-cancel", remaining[0].ID)
	must(err)
	if !send {
		t.Fatal("confirmed cancel did not restore option")
	}
	_, err = observe(drain, orderA, newer.ID, newer.Provider, "not_booked", "")
	must(err)
	// The synthetic adapter never actually delivers, charges, changes checkout,
	// mutates inventory, or changes the buyer order/draft.
	var total, fee int64
	var status, draftStatus string
	var payments, history, audited int
	must(admin.QueryRow(ctx, `SELECT total,delivery_minor,status FROM tezroq.orders WHERE id=$1`, orderA).Scan(&total, &fee, &status))
	must(admin.QueryRow(ctx, `SELECT status FROM tezroq.orders WHERE id=$1`, draft).Scan(&draftStatus))
	must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.payments WHERE order_id=$1`, orderA).Scan(&payments))
	must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.order_history WHERE order_id=$1`, orderA).Scan(&history))
	must(admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.audit_log WHERE store_id=$1 AND resource='external_courier_requests' AND (diff ? 'status') AND NOT (diff ? 'remote_ref')`, shop).Scan(&audited))
	if total != 10000000 || fee != 2000000 || status != "ready" || draftStatus != "draft" || payments != 0 || history != 1 || audited < 4 {
		t.Fatal(total, fee, status, draftStatus, payments, history, audited)
	}
	// No runtime route can invoke the sandbox or an external provider.
	router := chi.NewRouter()
	cart.Register(router, store.Handler{})
	w = httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/stores/"+shop+"/deliveries/"+orderA+"/external-dispatch", nil))
	if w.Code != http.StatusNotFound {
		t.Fatal(w.Code)
	}
}
