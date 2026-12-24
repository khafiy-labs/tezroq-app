package database

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/industries"
	"github.com/khafiy-labs/tezroq-app/internal/modules/quote"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// checkQuotes runs the furniture scenario of core.md §8 and T11: a stale
// quote version is refused with 409, accepting the current version twice at
// once creates one order, and the required advance opens one production task.
func checkQuotes(t *testing.T, dsn string) {
	const (
		yunusobod = "c0000000-0000-4000-8000-000000000002"
		warehouse = "e0000000-0000-4000-8000-000000000002"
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
	u, err := url.Parse(dsn)
	must(err)
	u.User = url.User(API)
	pool, err := Open(ctx, u.String(), API, "2", 2*time.Second)
	must(err)
	defer pool.Close()
	svc := quote.Service{Organization: seedAtlas, Store: yunusobod, Actor: seedMulti}
	in := func(fn func(tx pgx.Tx) error) error { return WithinTx(ctx, pool, fn) }
	template, err := industries.New("furniture", 1, warehouse, time.Now())
	must(err)
	h := sha256.Sum256([]byte("quote-seller"))
	_, err = admin.Exec(ctx, `INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email','multi@example.org',$2,$3)`, h[:], seedAtlas, yunusobod)
	must(err)
	router := chi.NewRouter()
	store.Handler{DB: pool, Origin: "https://example.org"}.Register(router)
	quote.Register(router, store.Handler{DB: pool, Origin: "https://example.org"})
	call := func(method, path, body string, want int) string {
		t.Helper()
		r := httptest.NewRequest(method, "/api/v1/stores/"+yunusobod+path, strings.NewReader(body))
		r.Header.Set("Origin", "https://example.org")
		r.AddCookie(&http.Cookie{Name: "__Host-session", Value: "quote-seller"})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, w.Code, want, w.Body)
		}
		return w.Body.String()
	}
	body, err := json.Marshal(template.Settings)
	must(err)
	call("PATCH", "/settings", string(body), 200)
	call("PATCH", "/settings", string(body), 409)
	openForQuotes(t, admin, seedAtlas, yunusobod, seedMulti)
	offers := template.Demo.Quotes
	week := offers[1].ValidUntil
	percent := template.Modules["prepayment"]["percent"].(int)

	var image string
	must(admin.QueryRow(ctx, `INSERT INTO tezroq.media(organization_id,store_id,owner_id,mime,expires_at)
 VALUES($1,$2,$3,'image/png',NULL) RETURNING id`, seedAtlas, yunusobod, seedMulti).Scan(&image))
	request := template.Demo.Product + " 2,4 x 2,2 m, image=" + image
	checkImage := func(actor, shop string, want bool) {
		t.Helper()
		var visible bool
		must(in(func(tx pgx.Tx) error {
			if err := store.Scope(ctx, tx, actor, seedAtlas, shop); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, "SELECT set_config('app.actor_id',$1,true)", actor); err != nil {
				return err
			}
			return tx.QueryRow(ctx, "SELECT EXISTS(SELECT FROM tezroq.media WHERE id=$1 AND mime='image/png')", image).Scan(&visible)
		}))
		if visible != want {
			t.Fatalf("image visibility = %t, want %t", visible, want)
		}
	}
	checkImage(seedMulti, yunusobod, true)
	checkImage(seedAtlasUser, yunusobod, false)
	checkImage(seedMulti, seedChil, false)

	var id string
	must(in(func(tx pgx.Tx) (e error) {
		id, e = svc.Request(ctx, tx, warehouse, "+998901112233", request)
		return
	}))
	offer := func(expected int, total int64) (int, error) {
		var v int
		err := in(func(tx pgx.Tx) (e error) {
			v, e = svc.Quote(ctx, tx, id, expected, quote.Offer{Total: total, AdvancePercent: percent, ValidUntil: week})
			return
		})
		return v, err
	}
	accept := func(version int) (string, error) {
		var order string
		err := in(func(tx pgx.Tx) (e error) {
			order, e = svc.Accept(ctx, tx, id, version)
			return
		})
		return order, err
	}
	if v, err := offer(0, offers[0].AmountMinor); err != nil || v != 1 {
		t.Fatalf("first offer: %d %v", v, err)
	}
	if _, err := offer(0, 450_000_000); !errors.Is(err, quote.ErrStale) {
		t.Fatalf("T11 offer on a stale version: %v", err)
	}
	if v, err := offer(1, offers[1].AmountMinor); err != nil || v != 2 {
		t.Fatalf("second offer: %d %v", v, err)
	}
	if _, err := accept(1); !errors.Is(err, quote.ErrStale) {
		t.Fatalf("T11 the old quote link must be refused: %v", err)
	}
	// The second version is accepted twice at the same time.
	orders := make([]string, 2)
	errs := make([]error, 2)
	var wg sync.WaitGroup
	for i := range orders {
		wg.Add(1)
		go func() { defer wg.Done(); orders[i], errs[i] = accept(2) }()
	}
	wg.Wait()
	must(errors.Join(errs...))
	order := orders[0]
	if order == "" || orders[1] != order {
		t.Fatalf("T11 double acceptance: %v", orders)
	}
	var ok bool
	must(admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM tezroq.orders WHERE source='quote' AND store_id=$2)=1
 AND (SELECT total=450000000 AND required_advance=135000000 AND status='pending' FROM tezroq.orders WHERE id=$1)
 AND (SELECT status='accepted' FROM tezroq.quotes WHERE order_id=$1)
 AND NOT EXISTS(SELECT FROM tezroq.production_tasks WHERE order_id=$1)`, order, yunusobod).Scan(&ok))
	if !ok {
		t.Fatal("accepting must create one pending order with a 30% advance")
	}
	if _, err := accept(1); !errors.Is(err, quote.ErrStale) {
		t.Fatalf("old version after acceptance: %v", err)
	}

	orderSvc := cart.Service{Scope: cart.Scope{OrganizationID: seedAtlas, StoreID: yunusobod, Currency: "UZS"}}
	rec := payment.Recorder{Organization: seedAtlas, Store: yunusobod, Actor: seedMulti}
	paid := int64(0)
	pay := func(key string, minor int64) {
		t.Helper()
		must(in(func(tx pgx.Tx) error {
			_, e := rec.Record(ctx, tx, key, payment.Manual{Amount: payment.Amount{Order: order, Currency: "UZS", Minor: minor}, Method: "cash", Reference: "KASSA-" + key, Confirmed: true})
			return e
		}))
		paid += minor
	}
	fulfillment := "in_transit"
	move := func(key, status string, version int64, want int) {
		t.Helper()
		must(in(func(tx pgx.Tx) error {
			facts := cart.OrderFacts{Paid: paid, RequiredAdvance: 135_000_000, SlotAvailable: true, Fulfillment: fulfillment}
			got, e := orderSvc.TransitionOrder(ctx, tx, seedMulti, key, cart.Transition{OrderID: order, ExpectedVersion: version, Status: status, Reason: "fixture"}, facts)
			if e == nil && got != want {
				t.Errorf("%s got %d want %d", key, got, want)
			}
			return e
		}))
	}
	move("quote-early", "confirmed", 1, 409)
	pay("quote-advance", 135_000_000)
	move("quote-confirm", "confirmed", 1, 200)
	must(admin.QueryRow(ctx, `SELECT count(*)=1 FROM tezroq.production_tasks WHERE order_id=$1`, order).Scan(&ok))
	if !ok {
		t.Fatal("the advance must open a production task")
	}
	// Converting again must not open a second task.
	must(in(func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, seedMulti, seedAtlas, yunusobod); err != nil {
			return err
		}
		return quote.Convert(ctx, tx, seedAtlas, yunusobod, order)
	}))
	var task string
	must(admin.QueryRow(ctx, `SELECT t.id::text FROM tezroq.production_tasks t JOIN tezroq.quotes q ON q.order_id=t.order_id
 WHERE t.order_id=$1 AND t.status='queued' AND q.status='converted' AND (SELECT count(*) FROM tezroq.production_tasks WHERE order_id=$1)=1`, order).Scan(&task))

	produce := func(expected int, to, reason string) error {
		return in(func(tx pgx.Tx) error { return svc.Production(ctx, tx, task, expected, to, reason) })
	}
	for _, c := range []struct {
		expected   int
		to, reason string
		want       error
	}{
		{1, "ready", "", quote.ErrInvalid},
		{1, "active", "", nil},
		{1, "review", "", quote.ErrStale},
		{2, "review", "", nil},
		{3, "active", "", quote.ErrInvalid},
		{3, "active", "eshik o‘lchami noto‘g‘ri", nil},
		{4, "review", "", nil},
		{5, "ready", "", nil},
	} {
		if err := produce(c.expected, c.to, c.reason); !errors.Is(err, c.want) {
			t.Fatalf("production %d→%s: %v want %v", c.expected, c.to, err, c.want)
		}
	}
	move("quote-processing", "processing", 2, 200)
	move("quote-ready", "ready", 3, 200)
	move("quote-early-finish", "completed", 4, 409)
	pay("quote-rest", 315_000_000)
	move("quote-before-delivery", "completed", 4, 409)
	fulfillment = "delivered"
	move("quote-finish", "completed", 4, 200)
	must(admin.QueryRow(ctx, `SELECT o.status='completed' AND (SELECT sum(amount_minor) FROM tezroq.payments WHERE order_id=$1)=o.total
 FROM tezroq.orders o WHERE o.id=$1`, order).Scan(&ok))
	if !ok {
		t.Fatal("completed quote order must have no open debt")
	}

	// An expired version cannot be accepted, and another store cannot see the quote.
	var late string
	must(in(func(tx pgx.Tx) (e error) {
		if late, e = svc.Request(ctx, tx, warehouse, "+998901112244", "Stol"); e != nil {
			return e
		}
		_, e = svc.Quote(ctx, tx, late, 0, quote.Offer{Total: 100_000_000, AdvancePercent: 30, ValidUntil: week})
		return e
	}))
	_, err = admin.Exec(ctx, `UPDATE tezroq.quote_versions SET valid_until=now()-interval '1 minute' WHERE quote_id=$1`, late)
	must(err)
	err = in(func(tx pgx.Tx) error { _, e := svc.Accept(ctx, tx, late, 1); return e })
	if !errors.Is(err, quote.ErrExpired) {
		t.Fatalf("expired quote: %v", err)
	}
	foreign := quote.Service{Organization: seedBahor, Store: seedBahorSt, Actor: seedMulti}
	err = in(func(tx pgx.Tx) error { _, e := foreign.Get(ctx, tx, id); return e })
	if !errors.Is(err, quote.ErrNotFound) {
		t.Fatalf("foreign store read a quote: %v", err)
	}

	// HTTP: the seller reads the quote and gets 409 for a stale version.
	got := call("GET", "/quotes/"+id, "", 200)
	if !strings.Contains(got, request) || !strings.Contains(got, `"status":"converted"`) || !strings.Contains(got, `"required_advance_minor":135000000`) || !strings.Contains(got, task) {
		t.Fatalf("quote read: %s", got)
	}
	call("POST", "/quotes/"+id+"/accept", `{"version":1}`, 409)
	call("POST", "/quotes", `{"warehouse_id":"`+warehouse+`","contact":"+998901112255","request":"Kreslo"}`, 201)
	call("POST", "/quotes/"+late+"/accept", `{"version":1}`, 409)
}
