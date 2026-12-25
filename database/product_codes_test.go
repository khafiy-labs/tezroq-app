package database

import (
	"fmt"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// codes returns the SKUs of a product in the order of their length and text.
func (w *planWorld) codes(product string) []string {
	w.t.Helper()
	rows, err := w.super.Query(w.t.Context(), "SELECT sku FROM tezroq.variants WHERE product_id=$1 ORDER BY length(sku),sku", product)
	if err != nil {
		w.t.Fatal(err)
	}
	list, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		w.t.Fatal(err)
	}
	return list
}

func TestProductCodes(t *testing.T) {
	w := newPlanWorld(t)
	category := w.category(planOrgA, planShopA, "Main")
	other := w.category(planOrgB, planShopB, "Main")
	products := quotaRoot + "products"
	body := func(name, more string) string {
		return fmt.Sprintf(`{"category":%q,"name":%q,"unit":"dona"%s}`, category, name, more)
	}
	create := func(name, more string, header ...string) string {
		t.Helper()
		return w.expect(201, "", "POST", products, "owner-a", body(name, more), header...)["id"].(string)
	}
	same := func(product string, want ...string) {
		t.Helper()
		if got := w.codes(product); !slices.Equal(got, want) {
			t.Fatalf("codes %v, want %v", got, want)
		}
	}
	taken := func(sku string, status int, out map[string]any) {
		t.Helper()
		if status != 409 || planCode(out) != "SKU_TAKEN" || out["error"].(map[string]any)["fields"].([]any)[0].(map[string]any)["value"] != sku {
			t.Fatal(status, out)
		}
	}
	variant := func(product string) string {
		return w.id("SELECT id FROM tezroq.variants WHERE product_id=$1 ORDER BY id LIMIT 1", product)
	}

	simple := create("Simple", "")
	same(simple, "T-1")
	detail := w.expect(200, "", "GET", products+"/"+simple, "owner-a", "")["variants"].([]any)[0].(map[string]any)
	if detail["sku"] != "T-1" || detail["barcode"] != nil {
		t.Fatal(detail)
	}
	// Another name, a repeated save and an empty code keep the code. A sale needs no barcode.
	for _, change := range []string{`{"name":"Renamed"}`, `{"name":"Renamed"}`} {
		w.change(200, "", "PATCH", "products", simple, "owner-a", change)
	}
	w.change(200, "", "PATCH", "variants", variant(simple), "owner-a", `{"sku":"","barcode":"","price_minor":"100"}`)
	w.change(200, "", "PATCH", "products", simple, "owner-a", `{"status":"published"}`)
	same(simple, "T-1")
	w.count(1, "SELECT count(*) FROM tezroq.variants WHERE product_id=$1 AND barcode IS NULL", simple)

	four := create("Shirt", `,"variants":[{"options":{"Rang":"Qora","Size":"S"}},{"options":{"Rang":"Qora","Size":"M"}},{"options":{"Rang":"Oq","Size":"S"}},{"options":{"Rang":"Oq","Size":"M"}}]`)
	same(four, "T-2", "T-3", "T-4", "T-5")
	w.expect(201, "", "POST", quotaRoot+"variants", "owner-a", fmt.Sprintf(`{"product_id":%q,"options":{"Rang":"Oq","Size":"L"},"price_minor":"700"}`, four))
	same(four, "T-2", "T-3", "T-4", "T-5", "T-6")
	w.count(700, "SELECT price_minor::int FROM tezroq.variants WHERE sku='T-6' AND store_id=$1", planShopA)
	w.expect(422, "INVALID_INPUT", "POST", quotaRoot+"variants", "owner-a", fmt.Sprintf(`{"product_id":%q,"options":{"Size":"XL"},"price_minor":"cheap"}`, four))
	if items := w.expect(200, "", "GET", products+"?q=t-6", "owner-a", "")["items"].([]any); len(items) != 1 {
		t.Fatal(items)
	}

	t.Run("a typed code that looks like a generated code", func(t *testing.T) {
		mixed := create("Mixed", `,"variants":[{"options":{"Size":"S"}},{"sku":"T-7","barcode":"478","options":{"Size":"M"}},{"sku":"","options":{"Size":"L"}}]`)
		same(mixed, "T-7", "T-8", "T-9")
		create("Typed", `,"sku":"T-10"`)
		same(create("Next", ""), "T-11")
		// The other store has its own numbers.
		b := w.expect(201, "", "POST", "/api/v1/stores/"+planShopB+"/products", "owner-b", fmt.Sprintf(`{"category":%q,"name":"B","unit":"dona"}`, other))["id"].(string)
		same(b, "T-1")
	})

	t.Run("no code goes to another product", func(t *testing.T) {
		try := func(sku string) {
			t.Helper()
			status, out := w.call("POST", products, "owner-a", body("Thief", fmt.Sprintf(`,"sku":%q`, sku)))
			taken(sku, status, out)
		}
		gone := create("Gone", "")
		code := w.codes(gone)[0]
		w.change(200, "", "DELETE", "products", gone, "owner-a", "")
		try(code)
		if next := w.codes(create("After", ""))[0]; next == code {
			t.Fatal(next)
		}
		typed := create("Typed again", `,"sku":"MINE"`)
		w.change(200, "", "PATCH", "variants", variant(typed), "owner-a", `{"sku":"YOURS"}`)
		try("MINE")
		w.change(200, "", "PATCH", "products", typed, "owner-a", `{"status":"archived"}`)
		try("YOURS")
		// The same product can take its earlier code again, also after a delete of the variant.
		w.change(200, "", "PATCH", "variants", variant(typed), "owner-a", `{"sku":"MINE"}`)
		same(typed, "MINE")
		w.change(200, "", "DELETE", "variants", variant(typed), "owner-a", "")
		w.expect(201, "", "POST", quotaRoot+"variants", "owner-a", fmt.Sprintf(`{"product_id":%q,"sku":"YOURS","options":{}}`, typed))
		same(typed, "YOURS")

		q := url.Values{"mode": {"create"}, "format": {"csv"}, "category": {category}}
		out := w.expect(200, "", "POST", quotaRoot+"catalog-import/preview?"+q.Encode(), "owner-a",
			importHeader+"\n,Old,dona,"+code+",,1000,,,,,\n,Now,dona,T-1,,1000,,,,,\n,New,dona,FREE,,1000,,,,,")
		if got := fmt.Sprint(out["issues"]); got != "[map[code:SKU_RETIRED line:2] map[code:SKU_EXISTS line:3]]" || out["token"] != nil {
			t.Fatal(out)
		}
		q.Set("mode", "update")
		update := "sku,price,stock\nT-1,2000,"
		token := w.expect(200, "", "POST", quotaRoot+"catalog-import/preview?"+q.Encode(), "owner-a", update)["token"].(string)
		q.Set("token", token)
		w.expect(200, "", "POST", quotaRoot+"catalog-import/commit?"+q.Encode(), "owner-a", update)
		w.count(200000, "SELECT price_minor::int FROM tezroq.variants WHERE product_id=$1", simple)
		same(simple, "T-1")
	})

	t.Run("a copy", func(t *testing.T) {
		old := w.codes(four)
		clone := w.change(201, "", "POST", "products", four, "owner-a", `{}`)["id"].(string)
		for _, code := range w.codes(clone) {
			if slices.Contains(old, code) || !strings.HasPrefix(code, "T-") {
				t.Fatal(code)
			}
		}
		if len(w.codes(clone)) != len(old) {
			t.Fatal(w.codes(clone))
		}
		same(four, old...)
		same(w.change(201, "", "POST", "products", simple, "owner-a", `{"prefix":"NEW-"}`)["id"].(string), "NEW-T-1")

		version := w.id("SELECT xmin::text FROM tezroq.products WHERE id=$1", simple)
		again := func(body string) (int, map[string]any) {
			return w.call("POST", products+"/"+simple+"/copy", "owner-a", body, "If-Match", version, "Idempotency-Key", "copy-1")
		}
		status, first := again(`{}`)
		if status != 201 {
			t.Fatal(status, first)
		}
		// The first request already made the copy, so the new version of the source has no effect.
		w.change(200, "", "PATCH", "products", simple, "owner-a", `{"name":"Renamed again"}`)
		if status, second := again(`{}`); status != 201 || second["id"] != first["id"] {
			t.Fatal(status, second)
		}
		w.expectAnswer(409, "IDEMPOTENCY_KEY_REUSED")(again(`{"prefix":"X-"}`))
	})

	t.Run("a repeated request", func(t *testing.T) {
		first := create("Once", "", "Idempotency-Key", "once")
		if again := create("Once", "", "Idempotency-Key", "once"); again != first {
			t.Fatal(again)
		}
		w.expect(409, "IDEMPOTENCY_KEY_REUSED", "POST", products, "owner-a", body("Other", ""), "Idempotency-Key", "once")
		w.expect(422, "INVALID_INPUT", "POST", products, "owner-a", body("Once", ""), "Idempotency-Key", strings.Repeat("k", 129))
		// The key belongs to one employee. A refused request leaves the key free.
		staff := w.expect(201, "", "POST", products, "staff-a", body("Once", ""), "Idempotency-Key", "once")["id"]
		if staff == first {
			t.Fatal(staff)
		}
		w.expect(422, "INVALID_INPUT", "POST", products, "owner-a", body("", ""), "Idempotency-Key", "fixed")
		create("Fixed", "", "Idempotency-Key", "fixed")
		// A late repeat does not bring a deleted product back.
		w.change(200, "", "DELETE", "products", first, "owner-a", "")
		if again := create("Once", "", "Idempotency-Key", "once"); again != first {
			t.Fatal(again)
		}
		w.count(0, "SELECT count(*) FROM tezroq.products WHERE id=$1", first)

		got := w.race(6, func(int) (int, map[string]any) {
			return w.call("POST", products, "owner-a", body("Together", ""), "Idempotency-Key", "together")
		})
		if got["201 "] != 6 {
			t.Fatal(got)
		}
		w.count(1, "SELECT count(*) FROM tezroq.products WHERE name='Together'")
	})

	t.Run("parallel requests", func(t *testing.T) {
		got := w.race(8, func(int) (int, map[string]any) { return w.call("POST", products, "owner-a", body("Parallel", "")) })
		if got["201 "] != 8 {
			t.Fatal(got)
		}
		got = w.race(6, func(i int) (int, map[string]any) {
			return w.call("POST", quotaRoot+"variants", "owner-a", fmt.Sprintf(`{"product_id":%q,"options":{"Rang":"Kok","Size":"%d"}}`, four, i))
		})
		if got["201 "] != 6 {
			t.Fatal(got)
		}
		got = w.race(6, func(int) (int, map[string]any) {
			return w.call("POST", products, "owner-a", body("Manual", `,"sku":"SAME"`))
		})
		if got["201 "] != 1 || got["409 SKU_TAKEN"] != 5 {
			t.Fatal(got)
		}
		// Half of the requests type the next numbers. Only they can lose.
		last := 0
		if err := w.super.QueryRow(t.Context(), "SELECT last FROM tezroq.sku_counters WHERE store_id=$1", planShopA).Scan(&last); err != nil {
			t.Fatal(err)
		}
		got = w.race(12, func(i int) (int, map[string]any) {
			if i%2 == 0 {
				return w.call("POST", quotaRoot+"variants", "owner-a", fmt.Sprintf(`{"product_id":%q,"sku":"T-%d","options":{"Number":"%d"}}`, four, last+1+i/2, i))
			}
			status, out := w.call("POST", products, "owner-a", body("Automatic", ""))
			if status != 201 {
				t.Errorf("a product without a code: %d %v", status, out)
			}
			return status, out
		})
		if got["201 "]+got["409 SKU_TAKEN"] != 12 {
			t.Fatal(got)
		}
		w.count(0, "SELECT count(*) FROM (SELECT FROM tezroq.variants GROUP BY store_id,sku HAVING count(*)>1) x")
		w.count(0, `SELECT count(*) FROM tezroq.variants v LEFT JOIN tezroq.sku_history h USING(organization_id,store_id,sku,product_id) WHERE h.sku IS NULL`)
	})

	t.Run("the stock search by code", func(t *testing.T) {
		inventory.Register(w.router, store.Handler{DB: w.api, Origin: origin})
		w.exec("INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES($1,$2,$3,'Main')", planOrgA, planShopA, planBranch)
		w.exec("INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name,is_default) VALUES($1,$2,$3,$4,'Main',true)", planOrgA, planShopA, planBranch, planWarehouse)
		create("Scanned", `,"sku":"OLD-CODE","barcode":"4780099"`)
		for q, sku := range map[string]string{"t-6": "T-6", "old-c": "OLD-CODE", "4780099": "OLD-CODE"} {
			items := w.expect(200, "", "GET", quotaRoot+"inventory?all=true&warehouse_id="+planWarehouse+"&q="+q, "owner-a", "")["items"].([]any)
			if len(items) != 1 || items[0].(map[string]any)["sku"] != sku {
				t.Fatal(q, items)
			}
		}
	})

	t.Run("isolation", func(t *testing.T) {
		inside := func(sql string, args ...any) (n int, err error) {
			err = pgx.BeginFunc(t.Context(), w.api, func(tx pgx.Tx) error {
				if err := tenant.Scope(t.Context(), tx, planOrgB, planShopB); err != nil {
					return err
				}
				return tx.QueryRow(t.Context(), sql, args...).Scan(&n)
			})
			return n, err
		}
		if n, err := inside("SELECT count(*) FROM tezroq.sku_history"); err != nil || n != 1 {
			t.Fatal(n, err)
		}
		if n, err := inside("SELECT count(*) FROM tezroq.product_requests"); err != nil || n != 0 {
			t.Fatal(n, err)
		}
		_, err := inside("DELETE FROM tezroq.sku_history RETURNING 1")
		planRefused(t, err, "42501", "")
		_, err = inside("SELECT last FROM tezroq.sku_counters")
		planRefused(t, err, "42501", "")
		_, err = inside("INSERT INTO tezroq.product_requests(organization_id,store_id,user_id,key,digest) VALUES($1,$2,$3,'k',sha256('')) RETURNING 1", planOrgA, planShopA, planOwnerA)
		planRefused(t, err, "42501", "")
	})
}

func TestProductCodesUpgrade(t *testing.T) {
	provider, super, _ := planDatabase(t)
	ctx := t.Context()
	if _, err := provider.UpTo(ctx, 112); err != nil {
		t.Fatal(err)
	}
	planFixture(t, super)
	w := &planWorld{t: t, super: super}
	category := w.category(planOrgA, planShopA, "Main")
	add := func(name, sku string) string {
		t.Helper()
		product := w.id("INSERT INTO tezroq.products(organization_id,store_id,category_id,name,unit) VALUES($1,$2,$3,$4,'dona') RETURNING id", planOrgA, planShopA, category, name)
		w.exec("INSERT INTO tezroq.variants(organization_id,store_id,product_id,sku,barcode,combination) VALUES($1,$2,$3,$4,'478','{}')", planOrgA, planShopA, product, sku)
		return product
	}
	first, second := add("First", "T-1"), add("Second", "OLD")
	up := func() {
		t.Helper()
		if _, err := provider.UpTo(ctx, 114); err != nil {
			t.Fatal(err)
		}
	}
	up()
	w.count(2, "SELECT count(*) FROM tezroq.sku_history h JOIN tezroq.variants v USING(organization_id,store_id,sku,product_id) WHERE v.barcode='478'")
	if _, err := provider.DownTo(ctx, 112); err != nil {
		t.Fatal(err)
	}
	up()
	if got := w.codes(add("Third", "")); !slices.Equal(got, []string{"T-2"}) {
		t.Fatal(got)
	}
	w.exec("DELETE FROM tezroq.variants WHERE product_id=$1", second)
	_, err := super.Exec(ctx, "UPDATE tezroq.variants SET sku='OLD' WHERE product_id=$1", first)
	planRefused(t, err, "23505", "sku_history_pkey")
	if _, err := provider.DownTo(ctx, 112); err == nil || !strings.Contains(err.Error(), "roll forward") {
		t.Fatal(err)
	}
}
