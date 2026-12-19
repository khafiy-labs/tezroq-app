package database

import (
	"fmt"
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
	product := catalog.Product{Name: "Shirt", Category: cat, Unit: "pcs"}
	for _, color := range []string{"red", "blue", "black"} {
		for _, size := range []string{"S", "M", "L", "XL"} {
			product.Variants = append(product.Variants, catalog.Variant{SKU: color + size, Barcode: fmt.Sprint(100 + len(product.Variants)), Options: map[string]string{"color": color, "size": size}})
		}
	}
	var image string
	must(tx.QueryRow(ctx, `INSERT INTO tezroq.media(organization_id,store_id,owner_id,mime,expires_at)
 VALUES($1,$2,$3,'image/png',NULL) RETURNING id`, seedAtlas, seedChil, seedMulti).Scan(&image))
	product.Images = []string{image}
	full, err := w.Create(ctx, product)
	must(err)
	count := func(id string, want int) {
		t.Helper()
		var n int
		must(tx.QueryRow(ctx, "SELECT count(*) FROM tezroq.variants WHERE product_id=$1", id).Scan(&n))
		if n != want {
			t.Fatalf("variants %d want %d", n, want)
		}
	}
	count(full, 12)
	product.Variants = product.Variants[:11]
	for i := range product.Variants {
		product.Variants[i].SKU = "small-" + product.Variants[i].SKU
	}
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
	check(clone, false)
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
	product.Variants = nil
	product.SKU = "simple"
	simple, err := w.Create(ctx, product)
	must(err)
	count(simple, 1)
	if _, err = w.Create(ctx, product); err == nil {
		t.Fatal("duplicate SKU")
	}
}
