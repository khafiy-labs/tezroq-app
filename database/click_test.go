package database

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// clickMock is the remote API of the provider. It never leaves the process.
type clickMock struct {
	sync.Mutex
	reports map[string]payment.Report
	refunds int
	// down fails the state request, lost fails a refund after the money moved.
	down, lost, refuse, noMove bool
	started, release           chan struct{}
}

func (m *clickMock) Status(ctx context.Context, transaction string) (payment.Report, error) {
	m.Lock()
	defer m.Unlock()
	if m.down {
		return payment.Report{}, context.DeadlineExceeded
	}
	return m.reports[transaction], ctx.Err()
}

func (m *clickMock) Refund(_ context.Context, transaction string) error {
	m.Lock()
	started, release := m.started, m.release
	if started != nil {
		m.started, m.release = nil, nil
		close(started)
		m.Unlock()
		<-release
		m.Lock()
	}
	defer m.Unlock()
	if m.refuse {
		return payment.ErrRefused
	}
	m.refunds++
	if m.noMove {
		return context.DeadlineExceeded
	}
	r := m.reports[transaction]
	r.State = payment.TransactionCancelled
	m.reports[transaction] = r
	if m.lost {
		return context.DeadlineExceeded
	}
	return nil
}

// checkClick runs the callbacks of a mocked CLICK. The method is off, so the
// test marks its orders in the database. No money moves.
func checkClick(t *testing.T, dsn string) {
	const (
		org, other        = "10000000-0000-4000-8000-0000000e3001", "10000000-0000-4000-8000-0000000e3002"
		shop, foreign     = "20000000-0000-4000-8000-0000000e3001", "20000000-0000-4000-8000-0000000e3002"
		branch, warehouse = "d0000000-0000-4000-8000-0000000e3001", "e0000000-0000-4000-8000-0000000e3001"
		owner, finance    = "30000000-0000-4000-8000-0000000e3001", "30000000-0000-4000-8000-0000000e3002"
		token             = "1:test"
		key               = "sandbox-key-not-real"
		history           = "shop/klik/me/orders"
		total             = int64(45_000_000)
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
	exec := func(sql string, args ...any) {
		t.Helper()
		must(execOK(admin.Exec(ctx, sql, args...)))
	}
	count := func(want int, sql string, args ...any) {
		t.Helper()
		var n int
		must(admin.QueryRow(ctx, sql, args...).Scan(&n))
		if n != want {
			t.Fatalf("got %d want %d: %s", n, want, sql)
		}
	}
	u, err := url.Parse(dsn)
	must(err)
	u.User = url.User(API)
	pool, err := Open(ctx, u.String(), API, "2", 2*time.Second)
	must(err)
	defer pool.Close()

	exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,'klik@example.org'),($2,'klik-finance@example.org')`, owner, finance)
	for i, id := range []string{org, other} {
		s, slug := []string{shop, foreign}[i], []string{"klik", "klik-ikki"}[i]
		exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,$2)`, id, slug)
		exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)`, id, s, slug)
		exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Markaz')`, id, s, branch)
		exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'Ombor',true)`, id, s, branch, warehouse)
		exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')`, id, s, owner)
		exec(`INSERT INTO tezroq.payment_methods(organization_id,store_id,method,merchant_ref,service_ref) VALUES ($1,$2,'click','12','34')`, id, s)
	}
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'finance')`, org, shop, finance)
	var refused *pgconn.PgError
	if _, err = admin.Exec(ctx, `UPDATE tezroq.payment_methods SET enabled=true WHERE method='click' AND store_id=$1`, shop); !errors.As(err, &refused) || refused.Code != "23514" {
		t.Fatalf("the database enables CLICK: %v", err)
	}
	var variant string
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		w, err := catalog.Open(ctx, tx, owner, org, shop)
		if err != nil {
			return err
		}
		category, err := w.Category(ctx, "Tortlar", nil)
		if err != nil {
			return err
		}
		product, err := w.Create(ctx, catalog.Product{Category: category, Name: "Tort", Unit: "pcs", Variants: []catalog.Variant{{SKU: "KLIK", Options: map[string]string{"size": "M"}}}})
		if err != nil {
			return err
		}
		if err = w.Transition(ctx, product, "published"); err != nil {
			return err
		}
		if err = tx.QueryRow(ctx, `SELECT id::text FROM tezroq.variants WHERE product_id=$1`, product).Scan(&variant); err != nil {
			return err
		}
		return inventory.Apply(ctx, tx, owner, org, shop, "klik-receipt", inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: variant, Quantity: "50"})
	}))
	exec(`UPDATE tezroq.variants SET price_minor=$2 WHERE id=$1`, variant, total)

	mock := &clickMock{reports: map[string]payment.Report{}}
	rec := payment.Recorder{Organization: org, Store: shop, Actor: finance}
	adapter := payment.ClickAdapter{Merchant: "12", Service: "34", Key: key, Pay: "https://pay.example.test/pay", Remote: mock}
	click := payment.ClickConnection(rec, adapter)
	router := chi.NewRouter()
	service := login.Service{DB: pool, Origin: origin, Buyer: func(raw string, now time.Time) (login.Account, []byte) { return integrations.Telegram(token, raw, now) }}
	service.Register(router)
	stores := store.Handler{DB: pool, Origin: origin}
	cart.Register(router, stores)
	payment.Register(router, stores, payment.Sandbox{}, click)
	// The same callback with the other store behind it.
	elsewhere := chi.NewRouter()
	payment.Register(elsewhere, stores, payment.Sandbox{}, payment.ClickConnection(payment.Recorder{Organization: other, Store: foreign, Actor: owner}, adapter))

	cookie := ""
	buyerID := "7301"
	send := func(method, path, key, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		r.Header.Set("Idempotency-Key", key)
		r.Header.Set("X-Telegram-User", buyerID)
		r.AddCookie(&http.Cookie{Name: "__Host-session", Value: cookie})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	call := func(method, path, key, body string, status int, contains ...string) map[string]any {
		t.Helper()
		w := send(method, path, key, body)
		if w.Code != status {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, status, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("missing %s in %s", part, w.Body)
			}
		}
		out := map[string]any{}
		must(json.Unmarshal(w.Body.Bytes(), &out))
		return out
	}
	loginBuyer := func(id string) {
		t.Helper()
		buyerID = id
		cookie = ""
		payload, e := json.Marshal(map[string]string{"initData": signedInitData(token, id)})
		must(e)
		w := send("POST", "auth/telegram", "", string(payload))
		if w.Code != 204 {
			t.Fatalf("Mini App login %d", w.Code)
		}
		cookie = w.Result().Cookies()[0].Value
	}
	loginBuyer("7301")
	orders := 0
	// place makes an order and its first attempt.
	placeQty := func(qty int) (order, attempt string) {
		t.Helper()
		orders++
		n := strconv.Itoa(orders)
		body := func(revision string) string {
			return `{"lines":[{"variant_id":"` + variant + `","quantity":"` + strconv.Itoa(qty) + `"}],"name":"Ali","phone":"901112233"` + options(shop, "cash", "pickup") + `,"pricing_revision":"` + revision + `"}`
		}
		revision := call("POST", "shop/klik/checkout/preview", "", body(""), 200)["pricing_revision"].(string)
		order = call("POST", "shop/klik/checkout", "order-"+n, body(revision), 201)["order_id"].(string)
		exec(`UPDATE tezroq.orders SET payment_method='click' WHERE id=$1`, order)
		attempt = call("POST", history+"/"+order+"/payment-attempts", "try-"+n, "{}", 201, `"amount_minor":"`+strconv.FormatInt(total*int64(qty), 10)+`"`)["attempt_id"].(string)
		return order, attempt
	}
	place := func() (string, string) { return placeQty(1) }
	type answer struct {
		Transaction int64  `json:"click_trans_id"`
		Attempt     string `json:"merchant_trans_id"`
		Prepare     int64  `json:"merchant_prepare_id"`
		Confirm     int64  `json:"merchant_confirm_id"`
		Error       int    `json:"error"`
	}
	type request struct {
		transaction, attempt, amount, failed, merchant, service string
		prepared                                                int64
	}
	// post signs without the code under test. prepared is zero in Prepare.
	post := func(router http.Handler, q request) (answer, int) {
		if q.amount == "" {
			q.amount = "450000.00"
		}
		if q.failed == "" {
			q.failed = "0"
		}
		if q.merchant == "" {
			q.merchant = "12"
		}
		if q.service == "" {
			q.service = "34"
		}
		action, prepared, at := "0", "", "2026-12-24 10:00:00"
		if q.prepared != 0 {
			action, prepared = "1", strconv.FormatInt(q.prepared, 10)
		}
		sum := md5.Sum([]byte(q.transaction + q.service + key + q.attempt + prepared + q.amount + action + at))
		form := url.Values{"click_trans_id": {q.transaction}, "service_id": {q.service}, "click_paydoc_id": {"1"}, "merchant_trans_id": {q.attempt}, "amount": {q.amount},
			"action": {action}, "error": {q.failed}, "error_note": {""}, "sign_time": {at}, "sign_string": {hex.EncodeToString(sum[:])}}
		if prepared != "" {
			form.Set("merchant_prepare_id", prepared)
		}
		r := httptest.NewRequest("POST", "/api/v1/webhooks/payments/click/"+q.merchant, strings.NewReader(form.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		var a answer
		_ = json.Unmarshal(w.Body.Bytes(), &a)
		return a, w.Code
	}
	expect := func(q request, code int) answer {
		t.Helper()
		a, status := post(router, q)
		if status != 200 || a.Error != code {
			t.Fatalf("%+v: status %d, answer %+v, want error %d", q, status, a, code)
		}
		return a
	}
	money := func(order string, receipts int, status string) {
		t.Helper()
		count(receipts, `SELECT count(*) FROM tezroq.payments WHERE order_id=$1`, order)
		call("GET", history+"/"+order, "", "", 200, `"status":"`+status+`"`)
	}

	t.Run("prepare, redirect and complete", func(t *testing.T) {
		order, attempt := place()
		link, err := click.Start(payment.Attempt{ID: attempt, Status: "open", Minor: total, Currency: "UZS"}, "https://shop.example.test/"+order)
		if err != nil || !strings.Contains(link, attempt) {
			t.Fatal(link, err)
		}
		expect(request{transaction: "1001", attempt: attempt, prepared: 1}, -6)
		first := expect(request{transaction: "1001", attempt: attempt}, 0)
		if first.Prepare == 0 || first.Transaction != 1001 || first.Attempt != attempt {
			t.Fatalf("%+v", first)
		}
		if again := expect(request{transaction: "1001", attempt: attempt}, 0); again != first {
			t.Fatalf("a repeated prepare got %+v, first %+v", again, first)
		}
		// The buyer comes back from the payment page before Complete, also with
		// words of success in the address.
		call("GET", history+"/"+order+"?payment_status=2&payment_id=1001", "", "", 200, `"status":"unpaid"`)
		money(order, 0, "unpaid")
		expect(request{transaction: "1001", attempt: attempt, prepared: first.Prepare, amount: "449999.99"}, -2)
		expect(request{transaction: "1001", attempt: attempt, prepared: first.Prepare + 1}, -6)
		expect(request{transaction: "1002", attempt: attempt, prepared: first.Prepare}, -6)
		money(order, 0, "unpaid")
		call("GET", history+"/"+order, "", "", 200, `"provider_pending":true`)
		call("POST", history+"/"+order+"/payment-attempts", "second-attempt", "{}", 409, "ATTEMPT_CLOSED")
		if done := expect(request{transaction: "1001", attempt: attempt, prepared: first.Prepare}, 0); done.Confirm != first.Prepare {
			t.Fatalf("%+v", done)
		}
		money(order, 1, "paid")
		// Repeated, late and contradicting callbacks change nothing.
		if done := expect(request{transaction: "1001", attempt: attempt, prepared: first.Prepare}, -4); done.Confirm != first.Prepare {
			t.Fatalf("%+v", done)
		}
		expect(request{transaction: "1001", attempt: attempt, prepared: first.Prepare, failed: "-5017"}, -4)
		expect(request{transaction: "1001", attempt: attempt}, -4)
		expect(request{transaction: "1003", attempt: attempt}, -4)
		money(order, 1, "paid")
		count(1, `SELECT count(*) FROM tezroq.payments WHERE order_id=$1 AND method='click' AND source='1001' AND amount_minor=45000000 AND currency='UZS'`, order)
		count(1, `SELECT count(*) FROM tezroq.outbox WHERE order_id=$1 AND kind='payment.recorded.v1'`, order)
		count(1, `SELECT count(*) FROM tezroq.payment_attempts WHERE order_id=$1 AND status='accepted'`, order)
		count(1, `SELECT count(*) FROM tezroq.journal_entries WHERE order_id=$1 AND debit='click' AND credit='advance'`, order)
	})

	t.Run("merchant and store", func(t *testing.T) {
		order, attempt := place()
		if a, status := post(elsewhere, request{transaction: "1101", attempt: attempt}); status != 200 || a.Error != -5 {
			t.Fatalf("another store took the attempt: %d %+v", status, a)
		}
		expect(request{transaction: "1101", attempt: "a0000000-0000-4000-8000-000000000125"}, -5)
		expect(request{transaction: "1101", attempt: "x' OR true"}, -5)
		expect(request{transaction: "1101", attempt: attempt, amount: "450000.01"}, -2)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/webhooks/payments/click/13", nil))
		if w.Code != 404 {
			t.Fatal("another merchant", w.Code)
		}
		w = httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/webhooks/payments/click/12", strings.NewReader("click_trans_id=1&service_id=34&merchant_trans_id="+attempt+"&amount=450000&action=0&error=0&sign_time=x&sign_string=00")))
		if w.Code != 200 || !strings.Contains(w.Body.String(), `"error":-1`) || strings.Contains(w.Body.String(), attempt) {
			t.Fatal("forged signature", w.Code, w.Body)
		}
		// A store that changed its identifiers takes no new payment.
		exec(`UPDATE tezroq.payment_methods SET service_ref='35' WHERE method='click' AND store_id=$1`, shop)
		expect(request{transaction: "1101", attempt: attempt}, -8)
		exec(`UPDATE tezroq.payment_methods SET service_ref='34' WHERE method='click' AND store_id=$1`, shop)
		count(0, `SELECT count(*) FROM tezroq.provider_transactions WHERE transaction_ref='1101'`)
		// One transaction belongs to one attempt.
		expect(request{transaction: "1101", attempt: attempt}, 0)
		_, second := place()
		expect(request{transaction: "1101", attempt: second}, -8)
		money(order, 0, "unpaid")
	})

	t.Run("cancelled, expired and closed", func(t *testing.T) {
		order, attempt := place()
		first := expect(request{transaction: "1201", attempt: attempt}, 0).Prepare
		expect(request{transaction: "1201", attempt: attempt, prepared: first, failed: "-5017"}, -9)
		expect(request{transaction: "1201", attempt: attempt, prepared: first}, -9)
		expect(request{transaction: "1201", attempt: attempt}, -9)
		// The attempt stays open for another try, which then expires.
		second := expect(request{transaction: "1202", attempt: attempt}, 0).Prepare
		exec(`UPDATE tezroq.provider_transactions SET created_at=now()-interval '61 minutes' WHERE transaction_ref='1202'`)
		expect(request{transaction: "1202", attempt: attempt, prepared: second}, -9)
		// The seller records a part in cash, so the amount of the attempt is old.
		third := expect(request{transaction: "1203", attempt: attempt}, 0).Prepare
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			cash := payment.Manual{Amount: payment.Amount{Order: order, Currency: "UZS", Minor: 100}, Method: "cash", Reference: "KASSA", Confirmed: true}
			if _, err := rec.Record(ctx, tx, "click/1203", cash); !errors.Is(err, payment.ErrInvalid) {
				t.Errorf("a manual receipt took the key of a provider: %v", err)
			}
			if _, err := rec.Record(ctx, tx, "klik-cash", cash); !errors.Is(err, payment.ErrConflict) {
				t.Fatalf("second method while payment unknown: %v", err)
			}
			return nil
		}))
		expect(request{transaction: "1203", attempt: attempt, prepared: third, failed: "-5017"}, -9)
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			_, err := rec.Record(ctx, tx, "klik-cash", payment.Manual{Amount: payment.Amount{Order: order, Currency: "UZS", Minor: 100}, Method: "cash", Reference: "KASSA", Confirmed: true})
			return err
		}))
		money(order, 1, "partial")

		order, attempt = place()
		fourth := expect(request{transaction: "1204", attempt: attempt}, 0).Prepare
		exec(`UPDATE tezroq.orders SET status='cancelled' WHERE id=$1`, order)
		expect(request{transaction: "1204", attempt: attempt, prepared: fourth}, -9)
		expect(request{transaction: "1205", attempt: attempt}, -9)
		money(order, 0, "unpaid")
	})

	t.Run("concurrency", func(t *testing.T) {
		order, attempt := place()
		replies := make(chan answer, 24)
		race := func(n int, make func(int) request) (codes map[int]int, ids map[int64]bool) {
			t.Helper()
			codes, ids = map[int]int{}, map[int64]bool{}
			for i := range n {
				go func() {
					a, status := post(router, make(i))
					if status != 200 {
						a.Error = status
					}
					replies <- a
				}()
			}
			for range n {
				a := <-replies
				codes[a.Error]++
				ids[a.Prepare] = true
			}
			return codes, ids
		}
		codes, ids := race(12, func(int) request { return request{transaction: "1301", attempt: attempt} })
		if codes[0] != 12 || len(ids) != 1 {
			t.Fatal("parallel prepare", codes, ids)
		}
		// Two transactions of one attempt complete at the same time.
		prepared := []int64{0, expect(request{transaction: "1302", attempt: attempt}, 0).Prepare}
		for id := range ids {
			prepared[0] = id
		}
		codes, _ = race(24, func(i int) request {
			return request{transaction: strconv.Itoa(1301 + i%2), attempt: attempt, prepared: prepared[i%2]}
		})
		if codes[0] != 1 || codes[-4] != 23 {
			t.Fatal("parallel complete", codes)
		}
		money(order, 1, "paid")
		count(1, `SELECT count(*) FROM tezroq.provider_transactions WHERE attempt_id=$1 AND state='paid'`, attempt)
	})

	t.Run("failure records nothing", func(t *testing.T) {
		order, attempt := place()
		id := expect(request{transaction: "1401", attempt: attempt}, 0).Prepare
		exec(`UPDATE tezroq.memberships SET blocked_at=now() WHERE store_id=$1 AND user_id=$2`, shop, finance)
		_, status := post(router, request{transaction: "1401", attempt: attempt, prepared: id})
		exec(`UPDATE tezroq.memberships SET blocked_at=NULL WHERE store_id=$1 AND user_id=$2`, shop, finance)
		if status != 503 {
			t.Fatal(status)
		}
		money(order, 0, "unpaid")
		expect(request{transaction: "1401", attempt: attempt, prepared: id}, 0)
		money(order, 1, "paid")
	})

	t.Run("reconcile", func(t *testing.T) {
		order, attempt := place()
		id := expect(request{transaction: "1501", attempt: attempt}, 0).Prepare
		report := payment.Report{Transaction: "1501", Merchant: "12", Service: "34", State: payment.TransactionPrepared, Attempt: attempt, Currency: "UZS", Minor: total}
		check := func(state string, want string, wantErr error) {
			t.Helper()
			report.State = state
			mock.reports["1501"] = report
			if got, err := click.Reconcile(ctx, pool, "1501"); got != want || !errors.Is(err, wantErr) {
				t.Fatalf("%s: %q %v", state, got, err)
			}
		}
		mock.down = true
		check(payment.TransactionPaid, "", payment.ErrUnknown)
		mock.down = false
		check(payment.TransactionPrepared, payment.TransactionPrepared, nil)
		check("odd", "", payment.ErrUnknown)
		report.Minor--
		check(payment.TransactionPaid, "", payment.ErrMismatch)
		report.Minor++
		money(order, 0, "unpaid")
		// The provider took the money but Complete got lost for hours.
		exec(`UPDATE tezroq.provider_transactions SET created_at=now()-interval '5 hours' WHERE transaction_ref='1501'`)
		check(payment.TransactionPaid, payment.TransactionPaid, nil)
		check(payment.TransactionPaid, payment.TransactionPaid, nil)
		money(order, 1, "paid")
		expect(request{transaction: "1501", attempt: attempt, prepared: id}, -4)
		check(payment.TransactionCancelled, "", payment.ErrMismatch)
		money(order, 1, "paid")

		order, attempt = place()
		id = expect(request{transaction: "1502", attempt: attempt}, 0).Prepare
		mock.reports["1502"] = payment.Report{Transaction: "1502", Merchant: "12", Service: "34", State: payment.TransactionCancelled, Attempt: attempt, Currency: "UZS", Minor: total}
		if state, err := click.Reconcile(ctx, pool, "1502"); err != nil || state != payment.TransactionCancelled {
			t.Fatal(state, err)
		}
		expect(request{transaction: "1502", attempt: attempt, prepared: id}, -9)
		// Money for a transaction that the store ended needs a person.
		mock.reports["1502"] = payment.Report{Transaction: "1502", Merchant: "12", Service: "34", State: payment.TransactionPaid, Attempt: attempt, Currency: "UZS", Minor: total}
		if _, err := click.Reconcile(ctx, pool, "1502"); !errors.Is(err, payment.ErrMismatch) {
			t.Fatal(err)
		}
		money(order, 0, "unpaid")
	})

	t.Run("refund", func(t *testing.T) {
		order, attempt := place()
		id := expect(request{transaction: "1601", attempt: attempt}, 0).Prepare
		expect(request{transaction: "1601", attempt: attempt, prepared: id}, 0)
		mock.reports["1601"] = payment.Report{Transaction: "1601", Merchant: "12", Service: "34", State: payment.TransactionPaid, Attempt: attempt, Currency: "UZS", Minor: total}
		var receipt string
		must(admin.QueryRow(ctx, `SELECT id::text FROM tezroq.payments WHERE order_id=$1`, order).Scan(&receipt))
		refund := func(source string, want error) string {
			t.Helper()
			out, err := click.Return(ctx, pool, rec, receipt, source, "qaytarish")
			if !errors.Is(err, want) {
				t.Fatalf("%s: %v, want %v", source, err, want)
			}
			return out
		}
		wrong := payment.ClickConnection(rec, payment.ClickAdapter{Merchant: "12", Service: "35", Key: key, Remote: mock})
		if _, err := wrong.Return(ctx, pool, rec, receipt, "foreign-account", "qaytarish"); !errors.Is(err, payment.ErrMismatch) {
			t.Fatal(err)
		}
		wrong = click
		wrong.Branch = "d0000000-0000-4000-8000-0000000e3999"
		if _, err := wrong.Return(ctx, pool, rec, receipt, "foreign-branch", "qaytarish"); !errors.Is(err, payment.ErrMismatch) {
			t.Fatal(err)
		}
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			if _, err := rec.ReserveRefund(ctx, tx, payment.Disbursement{Kind: "refund", Payment: receipt, Source: "manual-partial", Reason: "qaytarish", Minor: 100}); !errors.Is(err, payment.ErrMethod) {
				t.Fatal(err)
			}
			return nil
		}))
		mock.refuse = true
		refund("refused", payment.ErrRefused)
		mock.refuse, mock.down = false, true
		refund("back", payment.ErrUnknown)
		// A durable provider hold never times out into a second attempt.
		exec(`UPDATE tezroq.refund_holds SET created_at=now()-interval '2 days' WHERE payment_id=$1 AND source='back'`, receipt)
		// Without an answer the hold stays, so no second refund can start.
		refund("parallel", payment.ErrConflict)
		mock.down = false
		valid := mock.reports["1601"]
		for _, bad := range []payment.Report{
			{Transaction: "other", Merchant: "12", Service: "34", Attempt: attempt, Currency: "UZS", Minor: total, State: payment.TransactionPaid},
			{Transaction: "1601", Merchant: "12", Service: "35", Attempt: attempt, Currency: "UZS", Minor: total, State: payment.TransactionPaid},
			{Transaction: "1601", Merchant: "12", Service: "34", Attempt: "other", Currency: "UZS", Minor: total, State: payment.TransactionPaid},
			{Transaction: "1601", Merchant: "12", Service: "34", Attempt: attempt, Currency: "USD", Minor: total, State: payment.TransactionPaid},
			{Transaction: "1601", Merchant: "12", Service: "34", Attempt: attempt, Currency: "UZS", Minor: total - 1, State: payment.TransactionPaid},
		} {
			mock.reports["1601"] = bad
			refund("back", payment.ErrMismatch)
		}
		mock.reports["1601"] = valid
		// Original account drains after changing settings.
		exec(`UPDATE tezroq.payment_methods SET service_ref='35' WHERE method='click' AND store_id=$1`, shop)
		mock.lost = true
		refund("back", payment.ErrUnknown)
		exec(`UPDATE tezroq.payment_methods SET service_ref='34' WHERE method='click' AND store_id=$1`, shop)
		money(order, 1, "paid")
		mock.lost = false
		first := refund("back", nil)
		if again := refund("back", nil); again != first || mock.refunds != 1 {
			t.Fatalf("%d refunds, %s and %s", mock.refunds, first, again)
		}
		money(order, 1, "refunded")
		count(1, `SELECT count(*) FROM tezroq.disbursements WHERE payment_id=$1 AND register='click' AND amount_minor=45000000`, receipt)
		stranger := payment.Recorder{Organization: other, Store: foreign, Actor: owner}
		if _, err := click.Return(ctx, pool, stranger, receipt, "foreign", "x"); !errors.Is(err, payment.ErrDenied) {
			t.Fatal(err)
		}
	})

	t.Run("refund dispatch crash and concurrent replay", func(t *testing.T) {
		order, attempt := place()
		id := expect(request{transaction: "1602", attempt: attempt}, 0).Prepare
		expect(request{transaction: "1602", attempt: attempt, prepared: id}, 0)
		mock.reports["1602"] = payment.Report{Transaction: "1602", Merchant: "12", Service: "34", Attempt: attempt, Currency: "UZS", Minor: total, State: payment.TransactionPaid}
		var receipt string
		must(admin.QueryRow(ctx, `SELECT id::text FROM tezroq.payments WHERE order_id=$1`, order).Scan(&receipt))
		started, release := make(chan struct{}), make(chan struct{})
		mock.started, mock.release, mock.noMove = started, release, true
		ch := make(chan error, 1)
		go func() { _, err := click.Return(ctx, pool, rec, receipt, "crash", "qaytarish"); ch <- err }()
		select {
		case <-started:
		case err := <-ch:
			t.Fatalf("dispatch not started: %v", err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
		_, err := click.Return(ctx, pool, rec, receipt, "crash", "qaytarish")
		close(release)
		if !errors.Is(err, payment.ErrUnknown) {
			t.Fatalf("parallel %v", err)
		}
		if err = <-ch; !errors.Is(err, payment.ErrUnknown) {
			t.Fatal(err)
		}
		mock.noMove = false
		exec(`UPDATE tezroq.refund_holds SET created_at=now()-interval '2 days' WHERE payment_id=$1`, receipt)
		if _, err = click.Return(ctx, pool, rec, receipt, "crash", "qaytarish"); !errors.Is(err, payment.ErrUnknown) {
			t.Fatal(err)
		}
		if _, err = click.Return(ctx, pool, rec, receipt, "new-key", "qaytarish"); !errors.Is(err, payment.ErrConflict) {
			t.Fatal(err)
		}
		if mock.refunds != 2 {
			t.Fatalf("sent %d total refund calls", mock.refunds)
		}
		count(0, `SELECT count(*) FROM tezroq.disbursements WHERE payment_id=$1`, receipt)
		count(1, `SELECT count(*) FROM tezroq.refund_holds WHERE payment_id=$1 AND provider_dispatched_at IS NOT NULL AND cancelled_at IS NULL`, receipt)
		count(1, `SELECT count(*) FROM tezroq.audit_log a JOIN tezroq.refund_holds h ON a.resource_id=h.id WHERE h.payment_id=$1 AND a.resource='refund_holds' AND a.action='UPDATE' AND a.diff ? 'provider_dispatched_at' AND NOT (a.diff ? 'reason')`, receipt)
		if err := WithinTx(ctx, pool, func(tx pgx.Tx) error {
			if e := store.Scope(ctx, tx, finance, org, shop); e != nil {
				return e
			}
			_, e := tx.Exec(ctx, `UPDATE tezroq.refund_holds SET provider_dispatched_at=NULL WHERE payment_id=$1 AND source='crash'`, receipt)
			return e
		}); err == nil {
			t.Fatal("provider dispatch evidence reset")
		}

		money(order, 1, "paid")
		call("GET", history+"/"+order, "", "", 200, `"provider_refund_pending":true`)
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			if e := store.Scope(ctx, tx, finance, org, shop); e != nil {
				return e
			}
			work, e := dbsql.New(tx).GetWorkQueue(ctx, dbsql.GetWorkQueueParams{OrganizationID: org, StoreID: shop, ActorID: finance, Orders: true, Finance: true})
			if e != nil {
				return e
			}
			for _, row := range work {
				if row.Kind == "uncertain" && row.OrderID == order {
					return nil
				}
			}
			t.Fatal("uncertain refund missing from work queue")
			return nil
		}))
	})
	t.Run("two branch accounts and draining", func(t *testing.T) {
		loginBuyer("7302")
		const secondBranch = "d0000000-0000-4000-8000-0000000e3002"
		exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES($1,$2,$3,'Filial')`, org, shop, secondBranch)
		first := click
		first.Branch = branch
		second := payment.ClickConnection(rec, payment.ClickAdapter{Merchant: "12", Service: "35", Key: key, Remote: mock, Pay: "https://pay.example.test/pay"})
		second.Branch = secondBranch
		makeRouter := func(a, b payment.Connection) *chi.Mux {
			r := chi.NewRouter()
			payment.Register(r, stores, payment.Sandbox{}, a, b)
			return r
		}
		routes := makeRouter(first, second)
		aOrder, aAttempt := place()
		bOrder, bAttempt := place()
		exec(`UPDATE tezroq.orders SET branch_id=$2 WHERE id=$1`, bOrder, secondBranch)
		send := func(r http.Handler, q request, want int) answer {
			t.Helper()
			a, status := post(r, q)
			if status != 200 || a.Error != want {
				t.Fatalf("branch callback %d %+v want %d", status, a, want)
			}
			return a
		}
		send(routes, request{transaction: "1701", attempt: aAttempt, service: "35"}, -8)
		send(routes, request{transaction: "1702", attempt: bAttempt, service: "34"}, -8)
		a := send(routes, request{transaction: "1701", attempt: aAttempt, service: "34"}, 0)
		b := send(routes, request{transaction: "1702", attempt: bAttempt, service: "35"}, 0)
		previous := second
		previous.Drain = true
		draining := makeRouter(first, previous)
		send(draining, request{transaction: "1703", attempt: bAttempt, service: "35"}, -8)
		send(draining, request{transaction: "1702", attempt: bAttempt, service: "35", prepared: b.Prepare}, 0)
		send(draining, request{transaction: "1701", attempt: aAttempt, service: "34", prepared: a.Prepare}, 0)
		money(aOrder, 1, "paid")
		money(bOrder, 1, "paid")
		mock.reports["1701"] = payment.Report{Transaction: "1701", Merchant: "12", Service: "34", Attempt: aAttempt, Currency: "UZS", Minor: total, State: payment.TransactionPaid}
		mock.reports["1702"] = payment.Report{Transaction: "1702", Merchant: "12", Service: "35", Attempt: bAttempt, Currency: "UZS", Minor: total, State: payment.TransactionPaid}
		var aReceipt, bReceipt string
		must(admin.QueryRow(ctx, `SELECT id::text FROM tezroq.payments WHERE order_id=$1`, aOrder).Scan(&aReceipt))
		must(admin.QueryRow(ctx, `SELECT id::text FROM tezroq.payments WHERE order_id=$1`, bOrder).Scan(&bReceipt))
		if _, err := first.Return(ctx, pool, rec, bReceipt, "bad-branch", "qaytarish"); !errors.Is(err, payment.ErrMismatch) {
			t.Fatal(err)
		}
		before := mock.refunds
		_, err := previous.Return(ctx, pool, rec, bReceipt, "branch-b", "qaytarish")
		must(err)
		_, err = first.Return(ctx, pool, rec, aReceipt, "branch-a", "qaytarish")
		must(err)
		if mock.refunds != before+2 {
			t.Fatal("wrong number of branch refunds")
		}
		money(aOrder, 1, "refunded")
		money(bOrder, 1, "refunded")
		count(1, `SELECT count(*) FROM tezroq.provider_transactions WHERE payment_id=$1 AND branch_ref=$2 AND service_ref='35'`, bReceipt, secondBranch)
	})
	t.Run("partial provider refund remains manual work", func(t *testing.T) {
		loginBuyer("7303")
		order, attempt := placeQty(2)
		id := expect(request{transaction: "1801", attempt: attempt, amount: "900000.00"}, 0).Prepare
		expect(request{transaction: "1801", attempt: attempt, prepared: id, amount: "900000.00"}, 0)
		var receipt string
		must(admin.QueryRow(ctx, `SELECT id::text FROM tezroq.payments WHERE order_id=$1`, order).Scan(&receipt))
		// A frozen approved-return fixture, without pretending the external money moved.
		exec(`INSERT INTO tezroq.order_returns(organization_id,store_id,order_id,line_no,quantity,amount_minor,actor_id,reason,request_key,request_hash)
		 VALUES($1,$2,$3,1,1,45000000,$4,'fixture','partial-click',decode(repeat('ab',32),'hex'))`, org, shop, order, finance)
		mock.reports["1801"] = payment.Report{Transaction: "1801", Merchant: "12", Service: "34", Attempt: attempt, Currency: "UZS", Minor: 2 * total, State: payment.TransactionPaid}
		before := mock.refunds
		if _, err := click.Return(ctx, pool, rec, receipt, "partial", "qaytarish"); !errors.Is(err, payment.ErrConflict) {
			t.Fatal("whole refund must not exceed approval", err)
		}
		if mock.refunds != before {
			t.Fatal("unsupported partial refund contacted provider")
		}
		count(0, `SELECT count(*) FROM tezroq.disbursements WHERE payment_id=$1`, receipt)
		call("GET", history+"/"+order, "", "", 200, `"refund_due_minor":"45000000"`)
		must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
			if e := store.Scope(ctx, tx, finance, org, shop); e != nil {
				return e
			}
			work, e := dbsql.New(tx).GetWorkQueue(ctx, dbsql.GetWorkQueueParams{OrganizationID: org, StoreID: shop, ActorID: finance, Orders: true, Finance: true})
			if e != nil {
				return e
			}
			for _, row := range work {
				if row.Kind == "refund" && row.OrderID == order {
					return nil
				}
			}
			t.Fatal("partial provider refund missing from manual queue")
			return nil
		}))
	})

	// The tables keep tenants apart, and money rows stay as they are.
	must(WithinTx(ctx, pool, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, owner, other, foreign); err != nil {
			return err
		}
		var n int
		err := tx.QueryRow(ctx, `SELECT count(*) FROM tezroq.provider_transactions`).Scan(&n)
		if n != 0 {
			t.Errorf("another tenant sees %d transactions", n)
		}
		return err
	}))
	for _, sql := range []string{`UPDATE tezroq.provider_transactions SET transaction_ref='x'`, `DELETE FROM tezroq.provider_transactions`} {
		if _, err = pool.Exec(ctx, sql); !errors.As(err, &refused) || refused.Code != "42501" {
			t.Fatalf("%s: %v", sql, err)
		}
	}
}
