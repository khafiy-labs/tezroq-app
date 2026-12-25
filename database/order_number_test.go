package database

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/pressly/goose/v3"
)

// numberDatabase returns an empty database, a superuser and a pool of a role.
func numberDatabase(t *testing.T) (*pgx.Conn, func(role string) *pgxpool.Pool) {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL for a disposable PostgreSQL cluster")
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	root, err := pgx.Connect(t.Context(), dsn)
	must(err)
	name := fmt.Sprintf("order_numbers_%d", time.Now().UnixNano())
	must(execOK(root.Exec(t.Context(), "CREATE DATABASE "+name+" OWNER tezroq_migrate")))
	u, err := url.Parse(dsn)
	must(err)
	u.Path = "/" + name
	admin, err := pgx.Connect(t.Context(), u.String())
	must(err)
	t.Cleanup(func() {
		ctx := context.Background()
		_ = admin.Close(ctx)
		if _, err := root.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)"); err != nil {
			t.Error(err)
		}
		_ = root.Close(ctx)
	})
	return admin, func(role string) *pgxpool.Pool {
		t.Helper()
		u.User = url.User(role)
		pool, err := Open(t.Context(), u.String(), role, "1", 20*time.Second)
		must(err)
		t.Cleanup(pool.Close)
		return pool
	}
}

// The numbers of the old orders follow their creation, and an order that comes
// between the two migrations keeps the number after them.
func TestOrderNumberBackfill(t *testing.T) {
	const (
		org    = "10000000-0000-4000-8000-0000000000d1"
		shopA  = "20000000-0000-4000-8000-0000000000d1"
		shopB  = "20000000-0000-4000-8000-0000000000d2"
		empty  = "20000000-0000-4000-8000-0000000000d3"
		branch = "d0000000-0000-4000-8000-0000000000d1"
		user   = "30000000-0000-4000-8000-0000000000d1"
	)
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	admin, open := numberDatabase(t)
	pool := open(Migrator)
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	files, err := fs.Sub(migrations, "migrations")
	must(err)
	p, err := goose.NewProvider(goose.DialectPostgres, db, files)
	must(err)
	_, err = p.UpTo(ctx, 115)
	must(err)
	exec := func(sql string, args ...any) {
		t.Helper()
		must(execOK(admin.Exec(ctx, sql, args...)))
	}
	exec("INSERT INTO tezroq.users(id) VALUES ($1)", user)
	exec("INSERT INTO tezroq.organizations(id,name) VALUES ($1,'x')", org)
	for i, shop := range []string{shopA, shopB, empty} {
		exec("INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,'x',$3)", org, shop, "numbers-"+strconv.Itoa(i))
		exec("INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'x')", org, shop, branch)
	}
	order := func(n int) string { return fmt.Sprintf("40000000-0000-4000-8000-%012d", n) }
	add := func(shop string, n, age int) {
		t.Helper()
		exec("SELECT set_config('app.organization_id',$1,false),set_config('app.store_id',$2,false)", org, shop)
		id, key := order(n), sha256.Sum256([]byte(order(n)))
		exec("INSERT INTO tezroq.reservations(organization_id,store_id,id,actor_id,batch_hash,expires_at) VALUES ($1,$2,$3,$4,$5,now())", org, shop, id, user, key[:])
		exec(`INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total,branch_id)
 VALUES ($1,$2,$3,$4,$7,$5,$3,'+998000000000','UZS',0,$6)`, org, shop, id, user, key[:], branch, id)
		exec("INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason,created_at) VALUES ($1,$2,$3,1,$4,'pending','x',now()-$5*interval '1 hour')", org, shop, id, user, age)
	}
	// The ID order differs from the creation order.
	add(shopA, 1, 5)
	add(shopA, 2, 9)
	add(shopA, 3, 7)
	add(shopB, 4, 1)
	numbers := func(shop string) string {
		t.Helper()
		var out string
		must(admin.QueryRow(ctx, "SELECT coalesce(string_agg(right(id::text,1)||':'||coalesce(number::text,'-'),' ' ORDER BY id),'') FROM tezroq.orders WHERE store_id=$1", shop).Scan(&out))
		return out
	}
	_, err = p.UpTo(ctx, 116)
	must(err)
	add(shopA, 5, 0)
	add(shopA, 6, 0)
	add(empty, 7, 0)
	if got := numbers(shopA); got != "1:- 2:- 3:- 5:1004 6:1005" {
		t.Fatalf("between the migrations: %s", got)
	}
	for range 2 {
		must(Migrate(ctx, pool))
		for shop, want := range map[string]string{shopA: "1:1003 2:1001 3:1002 5:1004 6:1005", shopB: "4:1001", empty: "7:1001"} {
			if got := numbers(shop); got != want {
				t.Fatalf("store %s: got %s, want %s", shop, got, want)
			}
		}
		checkRowSecurity(t, pool)
	}
	add(shopB, 8, 0)
	if got := numbers(shopB); got != "4:1001 8:1002" {
		t.Fatal(got)
	}

	// The API cannot change a number or read a counter, and it cannot select a
	// number for a new order.
	api := open(API)
	denied := func(sql string, args ...any) {
		t.Helper()
		err := WithinTx(ctx, api, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, "SELECT set_config('app.organization_id',$1,true),set_config('app.store_id',$2,true)", org, shopA); err != nil {
				return err
			}
			return execOK(tx.Exec(ctx, sql, args...))
		})
		var db *pgconn.PgError
		if !errors.As(err, &db) || db.Code != "42501" {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	denied("UPDATE tezroq.orders SET number=7 WHERE id=$1", order(1))
	denied("SELECT last FROM tezroq.order_counters")
	denied("SELECT tezroq.assign_order_number()")
	spare := sha256.Sum256([]byte("chosen"))
	exec("INSERT INTO tezroq.reservations(organization_id,store_id,id,actor_id,batch_hash,expires_at) VALUES ($1,$2,$3,$4,$5,now())", org, shopA, order(9), user, spare[:])
	var chosen, seen int64
	must(WithinTx(ctx, api, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT set_config('app.organization_id',$1,true),set_config('app.store_id',$2,true)", org, shopA); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, `INSERT INTO tezroq.orders(organization_id,store_id,actor_id,request_key,request_hash,reservation_id,contact,currency,total,number)
 SELECT $1,$2,$3,'chosen',$4,$5,'x','UZS',0,1 RETURNING number`, org, shopA, user, spare[:], order(9)).Scan(&chosen); err != nil {
			return err
		}
		found, err := orders.Numbers(ctx, tx, org, shopA, []string{order(1), order(4)})
		seen = found[order(1)]
		if len(found) != 1 {
			t.Errorf("numbers of another store: %v", found)
		}
		return err
	}))
	if chosen != 1006 || seen != 1003 {
		t.Fatalf("got %d and %d", chosen, seen)
	}
	_, err = p.DownTo(ctx, 115)
	must(err)
	must(Migrate(ctx, pool))
	if got := numbers(shopB); got != "4:1001 8:1002" {
		t.Fatalf("after Down and Up: %s", got)
	}
}

// Parallel checkouts lock the stock, the order and the counter of the store.
// The test does not retry a transaction, so a deadlock fails it.
func TestOrderNumbersInParallel(t *testing.T) {
	const (
		org       = "10000000-0000-4000-8000-0000000000d5"
		shop      = "20000000-0000-4000-8000-0000000000d5"
		branch    = "d0000000-0000-4000-8000-0000000000d5"
		warehouse = "e0000000-0000-4000-8000-0000000000d5"
		owner     = "30000000-0000-4000-8000-0000000000d5"
		buyers    = 24
	)
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	admin, open := numberDatabase(t)
	must(Migrate(ctx, open(Migrator)))
	api := open(API)
	exec := func(sql string, args ...any) {
		t.Helper()
		must(execOK(admin.Exec(ctx, sql, args...)))
	}
	exec("INSERT INTO tezroq.users(id,email) VALUES ($1,'numbers@example.org')", owner)
	exec("INSERT INTO tezroq.organizations(id,name) VALUES ($1,'x')", org)
	exec("INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,'x','numbers')", org, shop)
	exec("INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'x')", org, shop, branch)
	exec("INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES ($1,$2,$3,$4,'x',true)", org, shop, branch, warehouse)
	exec("INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner')", org, shop, owner)
	var variants []string
	must(WithinTx(ctx, api, func(tx pgx.Tx) error {
		w, err := catalog.Open(ctx, tx, owner, org, shop)
		if err != nil {
			return err
		}
		category, err := w.Category(ctx, "x", nil)
		if err != nil {
			return err
		}
		for i := range 3 {
			product, err := w.Create(ctx, catalog.Product{Category: category, Name: "x", Unit: "pcs", Variants: []catalog.Variant{{SKU: "N-" + strconv.Itoa(i)}}})
			if err != nil {
				return err
			}
			if err = w.Transition(ctx, product, "published"); err != nil {
				return err
			}
			var id string
			if err = tx.QueryRow(ctx, "SELECT id::text FROM tezroq.variants WHERE product_id=$1", product).Scan(&id); err != nil {
				return err
			}
			variants = append(variants, id)
			if err = inventory.Apply(ctx, tx, owner, org, shop, "stock-"+strconv.Itoa(i), inventory.Movement{Kind: "receipt", Warehouse: warehouse, Variant: id, Quantity: "100"}); err != nil {
				return err
			}
		}
		return nil
	}))
	book := pricing.Book{}
	for _, id := range variants {
		book[id] = pricing.Rate{Currency: "UZS", Unit: "pcs", Minor: 100}
	}
	s := cart.Service{Scope: cart.Scope{OrganizationID: org, StoreID: shop, Currency: "UZS"}, Book: book}
	var version int64
	must(admin.QueryRow(ctx, "SELECT coalesce(max(version),0) FROM tezroq.settings_versions WHERE store_id=$1", shop).Scan(&version))
	refused := errors.New("the caller refuses the order")
	buy := func(n int) error {
		var lines []cart.ManualLine
		for i := range 2 {
			lines = append(lines, cart.ManualLine{ID: strconv.Itoa(i), Item: pricing.Selection{VariantID: variants[(n*(i+1)+i)%3], Quantity: "1", Unit: "pcs"}})
		}
		d, err := s.Manual(lines)
		if err != nil {
			return err
		}
		r := cart.CheckoutRequest{Draft: d, Warehouse: warehouse, Contact: "fixture", PricingRevision: d.Estimate.Version, SettingsVersion: version}
		var id string
		err = WithinTx(ctx, api, func(tx pgx.Tx) error {
			if err := store.Scope(ctx, tx, owner, org, shop); err != nil {
				return err
			}
			if id, err = s.Checkout(ctx, tx, owner, "buy-"+strconv.Itoa(n), r); err == nil && n%6 == 0 {
				err = refused
			}
			return err
		})
		if errors.Is(err, refused) {
			return nil
		}
		if err != nil || n%2 == 0 {
			return err
		}
		return WithinTx(ctx, api, func(tx pgx.Tx) error {
			status, err := s.TransitionOrder(ctx, tx, owner, "cancel-"+strconv.Itoa(n), cart.Transition{OrderID: id, ExpectedVersion: 1, Status: "cancelled", Reason: "x"}, cart.OrderFacts{})
			if err == nil && status != 200 {
				err = fmt.Errorf("cancel answered %d", status)
			}
			return err
		})
	}
	var group sync.WaitGroup
	failed := make([]error, buyers)
	for n := range buyers {
		group.Go(func() { failed[n] = buy(n) })
	}
	group.Wait()
	must(errors.Join(failed...))
	rows, err := admin.Query(ctx, "SELECT number FROM tezroq.orders WHERE store_id=$1 ORDER BY number", shop)
	must(err)
	got, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	must(err)
	var want []int64
	for n := range buyers - buyers/6 {
		want = append(want, int64(1001+n))
	}
	if !slices.Equal(got, want) {
		t.Fatalf("got %v", got)
	}
}
