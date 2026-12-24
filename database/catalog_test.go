package database

import (
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5/pgconn"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
)

func checkCatalog(t *testing.T, p *pgxpool.Pool) {
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	tx, err := p.Begin(ctx)
	must(err)
	defer tx.Rollback(ctx)
	w, err := catalog.Open(ctx, tx, seedMulti, seedAtlas, seedChil)
	must(err)
	root, err := w.Category(ctx, "Clothing", nil)
	must(err)
	cat, err := w.Category(ctx, "Shirts", &root)
	must(err)
	product := catalog.Product{Name: "Shirt", Category: cat, Unit: "pcs", Description: "Soft", Characteristics: []catalog.Characteristic{{Name: "Material", Value: "Cotton"}}}
	for _, color := range []string{"red", "blue", "black"} {
		for _, size := range []string{"S", "M", "L", "XL"} {
			product.Variants = append(product.Variants, catalog.Variant{SKU: color + size, Barcode: fmt.Sprint(100 + len(product.Variants)), Options: map[string]string{"color": color, "size": size}})
		}
	}
	var image string
	must(tx.QueryRow(ctx, `INSERT INTO tezroq.media(organization_id,store_id,owner_id,mime,expires_at)
 VALUES($1,$2,$3,'image/png',now()+interval '1 hour') RETURNING id`, seedAtlas, seedChil, seedMulti).Scan(&image))
	product.Images = []string{image}
	full, err := w.Create(ctx, product)
	must(err)
	var permanent bool
	must(tx.QueryRow(ctx, "SELECT expires_at IS NULL FROM tezroq.media WHERE id=$1", image).Scan(&permanent))
	if !permanent {
		t.Fatal("product media not promoted")
	}
	count := func(id string, want int) {
		t.Helper()
		var n int
		must(tx.QueryRow(ctx, "SELECT count(*) FROM tezroq.variants WHERE product_id=$1", id).Scan(&n))
		if n != want {
			t.Fatalf("variants %d want %d", n, want)
		}
	}
	// T01: even an actor who belongs to both organizations must switch scope.
	var exportID string
	must(tx.QueryRow(ctx, `INSERT INTO tezroq.sales_exports(organization_id,store_id,requester,business_day)
 VALUES($1,$2,$3,current_date) RETURNING id`, seedAtlas, seedChil, seedMulti).Scan(&exportID))
	mustCheck := func(visible bool) {
		t.Helper()
		var listed, detail, file, export bool
		must(tx.QueryRow(ctx, `SELECT
 EXISTS(SELECT FROM tezroq.products WHERE store_id=$1),
 EXISTS(SELECT FROM tezroq.products WHERE id=$2 AND status='draft'),
 EXISTS(SELECT FROM tezroq.media WHERE id=$3),
 EXISTS(SELECT FROM tezroq.sales_exports WHERE id=$4)`, seedChil, full, image, exportID).Scan(&listed, &detail, &file, &export))
		if listed != visible || detail != visible || file != visible || export != visible {
			t.Fatalf("T01 expected visibility %t, list/detail/file/export %t/%t/%t/%t", visible, listed, detail, file, export)
		}
	}
	mustCheck(true)
	_, err = catalog.Open(ctx, tx, seedMulti, seedBahor, seedBahorSt)
	must(err)
	mustCheck(false)
	tag, err := tx.Exec(ctx, "UPDATE tezroq.products SET status='archived' WHERE id=$1", full)
	must(err)
	if tag.RowsAffected() != 0 {
		t.Fatal("T01 foreign edit succeeded")
	}
	w, err = catalog.Open(ctx, tx, seedMulti, seedAtlas, seedChil)
	must(err)
	mustCheck(true)
	count(full, 12)
	t.Run("inventory", func(t *testing.T) { checkInventory(t, tx, full) })
	axes := []catalog.Axis{{Name: "color", Values: []string{"red", "blue", "black"}}, {Name: "size", Values: []string{"S", "M", "L", "XL"}}}
	total, err := catalog.Count(axes)
	must(err)
	var choices []catalog.Choice
	for i := range total {
		if i != 6 {
			choices = append(choices, catalog.Choice{Index: i, SKU: fmt.Sprintf("small-%d", i)})
		}
	}
	product.Variants, err = catalog.Select(axes, choices)
	must(err)
	id, err := w.Create(ctx, product)
	must(err)
	count(id, 11)
	check := func(id string, want bool) {
		t.Helper()
		var variant string
		must(tx.QueryRow(ctx, "SELECT id FROM tezroq.variants WHERE product_id=$1 LIMIT 1", id).Scan(&variant))
		ok, err := catalog.Saleable(ctx, tx, variant)
		must(err)
		if ok != want {
			t.Fatalf("saleable %v want %v", ok, want)
		}
	}
	check(id, false)
	must(w.Transition(ctx, id, "published"))
	check(id, true)
	clone, err := w.Copy(ctx, id, "new-")
	must(err)
	count(clone, 11)
	var kept bool
	must(tx.QueryRow(ctx, `SELECT description='Soft' AND characteristics='[{"name":"Material","value":"Cotton"}]' FROM tezroq.products WHERE id=$1`, clone).Scan(&kept))
	if !kept {
		t.Fatal("the copy lost the text for buyers")
	}
	check(clone, false)
	q := catalog.Search{Category: cat, Query: "HIR", Limit: 1}
	public, err := catalog.Public(ctx, tx, seedAtlas, seedChil, q)
	must(err)
	if len(public.Items) != 1 || public.Items[0].(catalog.PublicProduct).ID != id || public.Next != "" {
		t.Fatal(public)
	}
	// A parent category gives buyers the products of its subcategories.
	q.Category = root
	public, err = catalog.Public(ctx, tx, seedAtlas, seedChil, q)
	must(err)
	if len(public.Items) != 1 || public.Items[0].(catalog.PublicProduct).ID != id {
		t.Fatal(public)
	}
	// The seller list has the same rule, and it also finds a SKU and an empty stock.
	inside, err := catalog.Seller(ctx, tx, seedMulti, seedAtlas, seedChil, catalog.Search{Category: root, Query: "SMALL-1", Status: "published", Stock: "out"})
	must(err)
	if len(inside.Items) != 1 {
		t.Fatal(inside)
	}
	if p := inside.Items[0].(catalog.CostProduct); p.ID != id || p.Variants != 11 || p.SKU == "" || p.Available == nil || *p.Available != "0" {
		t.Fatalf("seller fields: %+v", p)
	}
	if _, err = catalog.Seller(ctx, tx, seedMulti, seedAtlas, seedChil, catalog.Search{Stock: "wrong"}); !errors.Is(err, catalog.ErrSearch) {
		t.Fatal(err)
	}
	q.Category = cat
	q.Status = "published"
	listed := func() catalog.CostProduct {
		t.Helper()
		page, err := catalog.Seller(ctx, tx, seedMulti, seedAtlas, seedChil, q)
		must(err)
		if len(page.Items) != 1 {
			t.Fatal(page)
		}
		return page.Items[0].(catalog.CostProduct)
	}
	if p := listed(); p.ID != id || p.Price != nil || p.Varies {
		t.Fatalf("product without prices: %+v", p)
	}
	_, err = tx.Exec(ctx, "UPDATE tezroq.variants SET price_minor=CASE sku WHEN 'small-0' THEN 18900000 WHEN 'small-1' THEN 19900000 END WHERE product_id=$1", id)
	must(err)
	if p := listed(); p.Price == nil || p.Price.Amount != "18900000" || p.Price.Currency != "UZS" || !p.Varies {
		t.Fatalf("lowest price: %+v", p)
	}
	q.Status = "draft"
	// Both drafts have the same transaction timestamp. UUID breaks the tie.
	for _, oldest := range []bool{false, true} {
		q.OldestFirst = oldest
		q.Cursor = ""
		a, b := full, clone
		if (a < b) != oldest {
			a, b = b, a
		}
		for i, want := range []string{a, b} {
			page, err := catalog.Seller(ctx, tx, seedMulti, seedAtlas, seedChil, q)
			must(err)
			if len(page.Items) != 1 || page.Items[0].(catalog.CostProduct).ID != want || (page.Next != "") != (i == 0) {
				t.Fatal(page)
			}
			q.Cursor = page.Next
		}
	}
	var copied int
	must(tx.QueryRow(ctx, `SELECT count(*) FROM tezroq.variants v JOIN tezroq.product_media m USING(organization_id,store_id,product_id)
 JOIN tezroq.option_values o ON o.variant_id=v.id WHERE v.product_id=$1 AND m.media_id=$2 AND v.barcode IS NULL`, clone, image).Scan(&copied))
	if copied != 22 {
		t.Fatalf("copied option values %d", copied)
	}
	_, err = catalog.Open(ctx, tx, seedMulti, seedAtlas, seedYunus)
	must(err)
	count(id, 0)
	w, err = catalog.Open(ctx, tx, seedMulti, seedAtlas, seedChil)
	must(err)
	must(w.Transition(ctx, id, "archived"))
	check(id, false)
	if w.Transition(ctx, id, "published") == nil {
		t.Fatal("republished archive")
	}
	sub, err := tx.Begin(ctx)
	must(err)
	_, err = sub.Exec(ctx, `WITH ids AS (SELECT gen_random_uuid() a,gen_random_uuid() b)
 INSERT INTO tezroq.categories(organization_id,store_id,id,name,parent_id)
 SELECT $1::uuid,$2::uuid,a,'A',b FROM ids UNION ALL SELECT $1,$2,b,'B',a FROM ids`, seedAtlas, seedChil)
	var cause *pgconn.PgError
	if !errors.As(err, &cause) || cause.Code != "23514" || cause.Message != "category cycle" {
		t.Fatalf("cycle: %v", err)
	}
	must(sub.Rollback(ctx))
	product.Variants = nil
	product.SKU = "simple"
	simple, err := w.Create(ctx, product)
	must(err)
	count(simple, 1)
	if _, err = w.Create(ctx, product); !errors.As(err, &cause) || cause.Code != "23505" {
		t.Fatalf("duplicate SKU: %v", err)
	}
}
