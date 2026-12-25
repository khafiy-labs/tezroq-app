package database

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog/starter"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/setup"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// starterWorld has a session for each account and the routes of the opening flow.
type starterWorld struct{ *planWorld }

func newStarterWorld(t *testing.T, accounts ...string) starterWorld {
	t.Helper()
	w := starterWorld{newPlanWorld(t)}
	setup.Register(w.router, store.Handler{DB: w.api, Origin: origin}, false)
	w.router.Post("/api/v1/organizations", organization.Create(w.api, origin))
	for _, account := range accounts {
		// "name/2" is the second device of the account.
		for _, device := range []string{account, account + "/2"} {
			sum := sha256.Sum256([]byte(device))
			w.exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES($1,'email',$2)", sum[:], "starter-"+account+"@example.org")
		}
	}
	return w
}

// open creates a store and returns its ID.
func (w starterWorld) open(device, industry, locale string, want int, key string) string {
	w.t.Helper()
	body := map[string]string{"name": "Do‘kon " + strings.TrimSuffix(device, "/2")}
	if industry != "" {
		body["industry"] = industry
	}
	if locale != "" {
		body["locale"] = locale
	}
	raw, _ := json.Marshal(body)
	out := w.expect(want, "", "POST", "/api/v1/organizations", device, string(raw), "Idempotency-Key", key)
	id, _ := out["store_id"].(string)
	if id == "" {
		w.t.Fatalf("no store: %v", out)
	}
	return id
}

// answer saves the business type as an answer of the setup.
func (w starterWorld) answer(device, shop, industry, locale string) {
	w.t.Helper()
	w.expect(200, "", "PUT", "/api/v1/stores/"+shop+"/setup", device, w.answers(shop, industry, locale))
}

func (w starterWorld) answers(shop, industry, locale string) string {
	w.t.Helper()
	version := w.id("SELECT version::text FROM tezroq.store_setups WHERE store_id=$1", shop)
	if locale != "" {
		locale = `,"locale":"` + locale + `"`
	}
	return fmt.Sprintf(`{"expected_version":%s,"answers":{"industry":%q}%s}`, version, industry, locale)
}

// names returns the names of the categories. The starter categories come first in their order.
func (w starterWorld) names(shop string) []string {
	w.t.Helper()
	rows, err := w.super.Query(w.t.Context(), `SELECT c.name FROM tezroq.categories c LEFT JOIN tezroq.starter_categories s ON s.category_id=c.id
 WHERE c.store_id=$1 ORDER BY s.key IS NULL,split_part(s.key,'.',1),s.position,c.name`, shop)
	if err != nil {
		w.t.Fatal(err)
	}
	names, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		w.t.Fatal(err)
	}
	return names
}

func (w starterWorld) has(shop string, want ...string) {
	w.t.Helper()
	if got := w.names(shop); !slices.Equal(got, want) {
		w.t.Fatalf("got categories %q, want %q", got, want)
	}
}

func (w starterWorld) starter(shop, key string) string {
	w.t.Helper()
	return w.id("SELECT category_id FROM tezroq.starter_categories WHERE store_id=$1 AND key=$2", shop, key)
}

// edit sends PATCH or DELETE for the current version of a category.
func (w starterWorld) edit(device, shop, method, id, body string) {
	w.t.Helper()
	version := w.id("SELECT xmin::text FROM tezroq.categories WHERE id=$1", id)
	w.expect(200, "", method, "/api/v1/stores/"+shop+"/categories/"+id, device, body, "If-Match", version)
}

func (w starterWorld) product(shop, category, status string) string {
	w.t.Helper()
	return w.id(`INSERT INTO tezroq.products(organization_id,store_id,category_id,name,unit,status)
 SELECT organization_id,id,$2,'Mahsulot','dona',$3 FROM tezroq.stores WHERE id=$1 RETURNING id`, shop, category, status)
}

// The list of the issue, in its order.
var starterLists = map[string][2][]string{
	"clothing":      {{"Futbolkalar", "Ko‘ylaklar", "Shimlar", "Ustki kiyimlar"}, {"Футболки", "Платья", "Брюки", "Верхняя одежда"}},
	"confectionery": {{"Tortlar", "Pishiriqlar", "Desertlar", "Pechenyelar"}, {"Торты", "Выпечка", "Десерты", "Печенье"}},
	"cosmetics":     {{"Makiyaj", "Yuz parvarishi", "Soch parvarishi", "Atirlar"}, {"Макияж", "Уход за лицом", "Уход за волосами", "Парфюмерия"}},
	"flowers":       {{"Guldastalar", "Atirgullar", "Kompozitsiyalar", "Sovg‘alar"}, {"Букеты", "Розы", "Композиции", "Подарки"}},
	"furniture":     {{"Divanlar", "Stollar", "Stullar", "Shkaflar"}, {"Диваны", "Столы", "Стулья", "Шкафы"}},
	"other":         {{"Mahsulotlar"}, {"Товары"}},
}

func TestStarterCategories(t *testing.T) {
	accounts := []string{"parallel", "tailor", "florist", "older", "own", "launched", "racer", "language"}
	for industry := range starterLists {
		accounts = append(accounts, industry+"-uz", industry+"-ru")
	}
	w := newStarterWorld(t, accounts...)
	uz := func(industry string) []string { return starterLists[industry][0] }

	t.Run("lists", func(t *testing.T) {
		for industry, names := range starterLists {
			for i, locale := range []string{"uz-Latn", "ru"} {
				shop := w.open(industry+"-"+locale[:2], industry, locale, 201, "")
				w.has(shop, names[i]...)
				var savedLocale, currency, zone string
				if err := w.super.QueryRow(t.Context(), `SELECT locale,currency,time_zone FROM tezroq.stores WHERE id=$1`, shop).Scan(&savedLocale, &currency, &zone); err != nil {
					t.Fatal(err)
				}
				if savedLocale != locale || currency != "UZS" || zone != "Asia/Tashkent" {
					t.Fatalf("defaults %s %s %s", savedLocale, currency, zone)
				}
				var both [2][]string
				var keys []string
				if err := w.super.QueryRow(t.Context(), `SELECT array_agg(name_uz ORDER BY position),array_agg(name_ru ORDER BY position),array_agg(key ORDER BY position)
 FROM tezroq.starter_categories WHERE store_id=$1`, shop).Scan(&both[0], &both[1], &keys); err != nil {
					t.Fatal(err)
				}
				if !slices.Equal(both[0], names[0]) || !slices.Equal(both[1], names[1]) {
					t.Fatalf("%s has the translations %q", industry, both)
				}
				for j, c := range starter.For(industry) {
					if keys[j] != c.Key || !strings.HasPrefix(c.Key, industry+".") {
						t.Fatalf("%s has the key %s at %d", industry, keys[j], j+1)
					}
				}
			}
		}
		w.expect(422, "INVALID_LOCALE", "POST", "/api/v1/organizations", "language", `{"name":"Til","industry":"other","locale":"en"}`)
	})

	t.Run("a repeated request creates no copy", func(t *testing.T) {
		got := w.race(8, func(i int) (int, map[string]any) {
			device := "parallel"
			if i%2 == 1 {
				device = "parallel/2"
			}
			return w.call("POST", "/api/v1/organizations", device, `{"name":"Parallel","industry":"clothing","locale":"uz-Latn"}`, "Idempotency-Key", "same")
		})
		if got["201 "] != 8 {
			t.Fatalf("parallel requests: %v", got)
		}
		shop := w.id("SELECT s.id FROM tezroq.stores s WHERE s.name='Parallel'")
		w.has(shop, uz("clothing")...)
		// A retry in the other language and a request with another key.
		w.expect(201, "", "POST", "/api/v1/organizations", "parallel", `{"name":"Parallel","industry":"clothing","locale":"ru"}`, "Idempotency-Key", "same")
		w.expect(200, "", "POST", "/api/v1/organizations", "parallel", `{"name":"Parallel","industry":"flowers","locale":"ru"}`, "Idempotency-Key", "new")
		w.has(shop, uz("clothing")...)
		// The same type again, in parallel and in the other language.
		body := w.answers(shop, "clothing", "ru")
		got = w.race(6, func(i int) (int, map[string]any) {
			return w.call("PUT", "/api/v1/stores/"+shop+"/setup", []string{"parallel", "parallel/2"}[i%2], body)
		})
		if got["200 "] != 6 {
			t.Fatalf("parallel answers: %v", got)
		}
		w.has(shop, uz("clothing")...)
	})

	t.Run("a new type in parallel", func(t *testing.T) {
		shop := w.open("racer", "other", "", 201, "")
		w.open("racer/2", "other", "", 200, "")
		w.has(shop, "Mahsulotlar")
		body := w.answers(shop, "furniture", "ru")
		got := w.race(6, func(i int) (int, map[string]any) {
			return w.call("PUT", "/api/v1/stores/"+shop+"/setup", []string{"racer", "racer/2"}[i%2], body)
		})
		if got["200 "] == 0 || got["200 "]+got["409 STALE_SETUP"]+got["409 CONFLICT"] != 6 {
			t.Fatalf("parallel answers: %v", got)
		}
		w.has(shop, starterLists["furniture"][1]...)
		w.expect(422, "INVALID_FIELD", "PUT", "/api/v1/stores/"+shop+"/setup", "racer", w.answers(shop, "other", "en"))

		// A product that another request adds at the same time keeps its category.
		sofas := w.starter(shop, "furniture.sofas")
		tx, err := w.super.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(context.Background()) }()
		if _, err := tx.Exec(t.Context(), `INSERT INTO tezroq.products(organization_id,store_id,category_id,name,unit)
 SELECT organization_id,id,$2,'Divan','dona' FROM tezroq.stores WHERE id=$1`, shop, sofas); err != nil {
			t.Fatal(err)
		}
		done := make(chan int, 1)
		body = strings.Replace(body, `"expected_version":1`, `"expected_version":2`, 1)
		body = strings.Replace(body, "furniture", "other", 1)
		go func() {
			code, _ := w.call("PUT", "/api/v1/stores/"+shop+"/setup", "racer", body)
			done <- code
		}()
		select {
		case code := <-done:
			t.Fatalf("the change did not wait for the product: %d", code)
		case <-time.After(300 * time.Millisecond):
		}
		if err := tx.Commit(t.Context()); err != nil {
			t.Fatal(err)
		}
		if code := <-done; code != 200 {
			t.Fatalf("the change after the product: %d", code)
		}
		w.has(shop, "Диваны", "Товары")
	})

	t.Run("a new type keeps the work of the seller", func(t *testing.T) {
		shop := w.open("tailor", "clothing", "uz-Latn", 201, "")
		seat := "/api/v1/stores/" + shop
		// The seller renames, fills and deletes. One category stays untouched.
		w.edit("tailor", shop, "PATCH", w.starter(shop, "clothing.tshirts"), `{"name":"Mayka"}`)
		w.product(shop, w.starter(shop, "clothing.dresses"), "archived")
		w.edit("tailor", shop, "DELETE", w.starter(shop, "clothing.trousers"), "")
		w.count(1, "SELECT count(*) FROM tezroq.starter_categories WHERE store_id=$1 AND key='clothing.trousers' AND category_id IS NULL", shop)
		w.expect(201, "", "POST", seat+"/categories", "tailor", `{"name":" gullar "}`)
		w.answer("tailor", shop, "flowers", "ru")
		w.has(shop, "Mayka", "Ko‘ylaklar", "Букеты", "Розы", "Композиции", "Подарки", " gullar ")

		// The return of the first type brings back only what the server removed.
		w.answer("tailor", shop, "clothing", "uz-Latn")
		w.has(shop, "Mayka", "Ko‘ylaklar", "Ustki kiyimlar", " gullar ")
		w.count(4, "SELECT count(*) FROM tezroq.starter_categories WHERE store_id=$1", shop)
		// An empty answer of an older client is not a type.
		w.expect(200, "", "PUT", seat+"/setup", "tailor", `{"expected_version":3,"answers":{}}`)
		w.answer("tailor", shop, "clothing", "ru")
		w.has(shop, "Mayka", "Ko‘ylaklar", "Ustki kiyimlar", " gullar ")
	})

	t.Run("a place in the tree and an image are changes too", func(t *testing.T) {
		shop := w.open("florist", "flowers", "", 201, "")
		seat := "/api/v1/stores/" + shop
		w.edit("florist", shop, "PATCH", w.starter(shop, "flowers.roses"), `{"parent_id":"`+w.starter(shop, "flowers.bouquets")+`"}`)
		w.exec(`INSERT INTO tezroq.media(organization_id,store_id,owner_id,mime,width,height)
 SELECT organization_id,store_id,user_id,'image/png',1,1 FROM tezroq.memberships WHERE store_id=$1`, shop)
		w.exec("UPDATE tezroq.categories SET media_id=(SELECT id FROM tezroq.media WHERE store_id=$1) WHERE id=$2", shop, w.starter(shop, "flowers.gifts"))
		// A name of the seller that is equal to a starter category is not repeated.
		w.expect(201, "", "POST", seat+"/categories", "florist", `{"name":"ТОВАРЫ"}`)
		w.answer("florist", shop, "other", "")
		w.has(shop, "Guldastalar", "Atirgullar", "Sovg‘alar", "ТОВАРЫ")
	})

	t.Run("older stores", func(t *testing.T) {
		// An older client gives the type later. The locale of the store applies.
		shop := w.open("older", "", "", 201, "")
		w.has(shop)
		w.exec("UPDATE tezroq.stores SET locale='ru' WHERE id=$1", shop)
		w.expect(200, "", "PUT", "/api/v1/stores/"+shop+"/setup", "older", `{"expected_version":1,"answers":{"preparation":"ready"}}`)
		w.has(shop)
		w.answer("older", shop, "cosmetics", "")
		w.has(shop, starterLists["cosmetics"][1]...)

		// A draft with its own categories gets nothing, also with a new type.
		shop = w.open("own", "", "", 201, "")
		w.expect(201, "", "POST", "/api/v1/stores/"+shop+"/categories", "own", `{"name":"Kitoblar"}`)
		for _, industry := range []string{"clothing", "furniture"} {
			w.answer("own", shop, industry, "uz-Latn")
			w.has(shop, "Kitoblar")
		}

		// A launched store with old unfinished answers gets nothing.
		shop = w.open("launched", "", "", 201, "")
		w.exec("UPDATE tezroq.store_setups SET launched_at=now() WHERE store_id=$1", shop)
		w.answer("launched", shop, "clothing", "uz-Latn")
		w.has(shop)
	})

	t.Run("tenant", func(t *testing.T) {
		shop := w.id("SELECT id FROM tezroq.stores WHERE name='Parallel'")
		err := pgx.BeginFunc(t.Context(), w.api, func(tx pgx.Tx) error {
			var n int
			count := func() int {
				if err := tx.QueryRow(t.Context(), "SELECT count(*) FROM tezroq.starter_categories").Scan(&n); err != nil {
					t.Fatal(err)
				}
				return n
			}
			if count() != 0 {
				t.Errorf("%d rows without a store", n)
			}
			if err := tenant.Scope(t.Context(), tx, planOrgA, planShopA); err != nil {
				return err
			}
			if count() != 0 {
				t.Errorf("%d rows in another store", n)
			}
			if err := tenant.Scope(t.Context(), tx, w.id("SELECT organization_id FROM tezroq.stores WHERE id=$1", shop), shop); err != nil {
				return err
			}
			if count() != 4 {
				t.Errorf("%d rows in the store", n)
			}
			var update, worker bool
			if err := tx.QueryRow(t.Context(), `SELECT has_any_column_privilege('tezroq_api','tezroq.starter_categories','UPDATE'),
 has_any_column_privilege('tezroq_worker','tezroq.starter_categories','SELECT')`).Scan(&update, &worker); err != nil {
				return err
			}
			if update || worker {
				t.Error("a role has a grant that it does not need")
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	})

	t.Run("buyers see only categories with products", func(t *testing.T) {
		shop := w.id("SELECT id FROM tezroq.stores WHERE name='Parallel'")
		path := "/api/v1/shop/" + w.id("SELECT slug FROM tezroq.stores WHERE id=$1", shop) + "/categories"
		shown := func(locale string) (names []string) {
			t.Helper()
			items, _ := w.expect(200, "", "GET", path+locale, "parallel", "")["items"].([]any)
			for _, item := range items {
				names = append(names, item.(map[string]any)["name"].(string))
			}
			return names
		}
		w.product(shop, w.starter(shop, "clothing.trousers"), "draft")
		if got := shown(""); len(got) != 0 {
			t.Fatalf("empty categories: %q", got)
		}
		w.product(shop, w.starter(shop, "clothing.dresses"), "published")
		if got := shown(""); !slices.Equal(got, []string{"Ko‘ylaklar"}) {
			t.Fatalf("got %q", got)
		}
		if got := shown("?locale=ru"); !slices.Equal(got, []string{"Платья"}) {
			t.Fatalf("Russian display: %q", got)
		}
		dress := w.starter(shop, "clothing.dresses")
		sellerPath := "/api/v1/stores/" + shop + "/categories"
		entry := w.expect(200, "", "GET", sellerPath+"/"+dress+"?locale=ru", "parallel", "")
		if entry["name"] != "Ko‘ylaklar" || entry["display_name"] != "Платья" {
			t.Fatal(entry)
		}
		if code, _ := w.call("GET", sellerPath+"?locale=ru", "florist", ""); code != 404 {
			t.Fatalf("foreign got %d", code)
		}
		w.expect(200, "", "PATCH", sellerPath+"/"+dress, "parallel", `{"name":"Atlas maxsus"}`, "If-Match", entry["version"].(string))
		if got := shown("?locale=ru"); !slices.Equal(got, []string{"Atlas maxsus"}) {
			t.Fatalf("manual label lost: %q", got)
		}

	})
}

// The categories count in the plan, but a full plan never stops the opening.
func TestStarterCategoriesPlan(t *testing.T) {
	w := newStarterWorld(t, "free", "small", "kept", "shadow")
	w.mode("categories", "enforce")
	capacity := func(shop string) (used int64) {
		t.Helper()
		if err := pgx.BeginFunc(t.Context(), w.api, func(tx pgx.Tx) error {
			if err := tenant.Scope(t.Context(), tx, w.id("SELECT organization_id FROM tezroq.stores WHERE id=$1", shop), shop); err != nil {
				return err
			}
			return tx.QueryRow(t.Context(), "SELECT tezroq.plan_used('categories',clock_timestamp())").Scan(&used)
		}); err != nil {
			t.Fatal(err)
		}
		return used
	}
	fill := func(shop string, n int) {
		w.exec("INSERT INTO tezroq.categories(organization_id,store_id,name) SELECT organization_id,id,'Fixture '||i FROM tezroq.stores,generate_series(1,$2::int) i WHERE id=$1", shop, n)
	}

	shop := w.open("free", "clothing", "", 201, "")
	if got := capacity(shop); got != 4 {
		t.Fatalf("the plan counts %d categories", got)
	}
	fill(shop, 6)
	w.expect(409, "LIMIT_REACHED", "POST", "/api/v1/stores/"+shop+"/categories", "free", `{"name":"Ortiqcha"}`)
	// The new type takes the places of the old one, also in a full plan.
	w.answer("free", shop, "flowers", "")
	if got := w.names(shop)[:4]; !slices.Equal(got, starterLists["flowers"][0]) || capacity(shop) != 10 {
		t.Fatalf("a full plan got %q", got)
	}

	// The kept categories leave two places for the new type.
	shop = w.open("kept", "clothing", "", 201, "")
	for _, key := range []string{"tshirts", "dresses", "trousers", "outerwear"} {
		w.product(shop, w.starter(shop, "clothing."+key), "draft")
	}
	fill(shop, 4)
	w.answer("kept", shop, "flowers", "")
	if got := w.names(shop)[4:6]; !slices.Equal(got, starterLists["flowers"][0][:2]) || capacity(shop) != 10 {
		t.Fatalf("two places got %q", got)
	}

	// Another free plan can have fewer places than the list.
	if err := pgx.BeginFunc(t.Context(), w.super, func(tx pgx.Tx) error {
		if _, err := tx.Exec(t.Context(), "SET LOCAL session_replication_role=replica"); err != nil {
			return err
		}
		_, err := tx.Exec(t.Context(), "UPDATE tezroq.plan_entitlements SET amount=2 WHERE plan_code='free' AND metric='categories'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	w.has(w.open("small", "clothing", "", 201, ""), starterLists["clothing"][0][:2]...)
	w.mode("categories", "shadow")
	w.has(w.open("shadow", "clothing", "", 201, ""), starterLists["clothing"][0]...)
}

// The migration changes no category, in both directions.
func TestStarterCategoriesMigration(t *testing.T) {
	provider, super, _ := planDatabase(t)
	ctx := t.Context()
	if _, err := provider.UpTo(ctx, 119); err != nil {
		t.Fatal(err)
	}
	planFixture(t, super)
	if _, err := super.Exec(ctx, "INSERT INTO tezroq.categories(organization_id,store_id,name) VALUES($1,$2,'Eski')", planOrgA, planShopA); err != nil {
		t.Fatal(err)
	}
	snapshot := func() (out string) {
		t.Helper()
		if err := super.QueryRow(ctx, "SELECT jsonb_agg(c ORDER BY id)::text FROM tezroq.categories c").Scan(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	before := snapshot()
	for range 2 {
		if _, err := provider.UpTo(ctx, 120); err != nil {
			t.Fatal(err)
		}
		planCount(t, super, 0, "SELECT count(*) FROM tezroq.starter_categories")
		if snapshot() != before {
			t.Fatal("Up changed the categories")
		}
		if _, err := provider.DownTo(ctx, 119); err != nil {
			t.Fatal(err)
		}
		if snapshot() != before {
			t.Fatal("Down changed the categories")
		}
	}
}
