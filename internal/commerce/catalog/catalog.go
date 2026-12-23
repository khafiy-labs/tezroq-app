// Package catalog operates inside a caller-owned transaction. Roll back on any error.
package catalog

import (
	"context"
	"errors"
	"maps"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

type Writer struct {
	tx        pgx.Tx
	org, shop string
}

func Open(ctx context.Context, tx pgx.Tx, actor, org, shop string) (Writer, error) {
	if err := store.Scope(ctx, tx, actor, org, shop); err != nil {
		return Writer{}, err
	}
	m, err := access.Load(ctx, tx, org, shop, actor)
	if err != nil {
		return Writer{}, err
	}
	if !m.Allows(access.CatalogWrite) {
		return Writer{}, errors.New("catalog.write required")
	}
	return Writer{tx, org, shop}, tenant.Actor(ctx, tx, actor)
}

type Variant struct {
	SKU, Barcode string
	Options      map[string]string
}

// SKUTakenError reports a SKU that another variant in the store already uses.
type SKUTakenError struct {
	SKU string
	err error
}

func (e *SKUTakenError) Error() string { return "SKU is taken: " + e.err.Error() }
func (e *SKUTakenError) Unwrap() error { return e.err }

// skuTaken names the SKU when err violates the unique SKU constraint. Other
// errors, including a repeated option combination, pass through unchanged.
func skuTaken(err error, sku string) error {
	var db *pgconn.PgError
	if errors.As(err, &db) && db.Code == "23505" && db.ConstraintName == "variants_organization_id_store_id_sku_key" {
		return &SKUTakenError{sku, err}
	}
	return err
}

type Product struct {
	Category, Name, Unit string
	Images               []string
	Variants             []Variant
	// SKU and Barcode supply the hidden variant for a simple product.
	SKU, Barcode string
}

func (w Writer) Category(ctx context.Context, name string, parent *string) (string, error) {
	var id string
	err := w.tx.QueryRow(ctx, `INSERT INTO tezroq.categories(organization_id,store_id,name,parent_id)
 VALUES($1,$2,$3,$4) RETURNING id`, w.org, w.shop, name, parent).Scan(&id)
	return id, err
}

func (w Writer) Create(ctx context.Context, p Product) (string, error) {
	if len(p.Variants) == 0 {
		p.Variants = []Variant{{SKU: p.SKU, Barcode: p.Barcode}}
	}
	if err := store.ConsumeProduct(ctx, w.tx, w.org, w.shop); err != nil {
		return "", err
	}
	var id string
	err := w.tx.QueryRow(ctx, `INSERT INTO tezroq.products(organization_id,store_id,category_id,name,unit)
 VALUES($1,$2,$3,$4,$5) RETURNING id`, w.org, w.shop, p.Category, p.Name, p.Unit).Scan(&id)
	if err != nil {
		return "", err
	}
	for _, image := range p.Images {
		tag, err := w.tx.Exec(ctx, `INSERT INTO tezroq.product_media(organization_id,store_id,product_id,media_id)
 SELECT organization_id,store_id,$3,id FROM tezroq.media
 WHERE organization_id=$1 AND store_id=$2 AND id=$4 AND expires_at IS NULL AND mime LIKE 'image/%'`, w.org, w.shop, id, image)
		if err != nil {
			return "", err
		}
		if tag.RowsAffected() != 1 {
			return "", pgx.ErrNoRows
		}
	}
	for _, v := range p.Variants {
		if err := w.add(ctx, id, v); err != nil {
			return "", err
		}
	}
	return id, nil
}

func (w Writer) add(ctx context.Context, id string, v Variant) error {
	keys := slices.Sorted(maps.Keys(v.Options))
	pairs := make([]string, 0, 2*len(keys))
	for _, k := range keys {
		pairs = append(pairs, k, v.Options[k])
	}
	var variant string
	err := w.tx.QueryRow(ctx, `INSERT INTO tezroq.variants(organization_id,store_id,product_id,sku,barcode,combination)
 VALUES($1,$2,$3,$4,nullif($5,''),$6) RETURNING id`, w.org, w.shop, id, v.SKU, v.Barcode, pairs).Scan(&variant)
	if err != nil {
		return skuTaken(err, v.SKU)
	}
	for _, k := range keys {
		_, err = w.tx.Exec(ctx, `INSERT INTO tezroq.attributes(organization_id,store_id,name) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, w.org, w.shop, k)
		if err != nil {
			return err
		}
		_, err = w.tx.Exec(ctx, `INSERT INTO tezroq.option_values(organization_id,store_id,variant_id,attribute_id,value)
 SELECT organization_id,store_id,$4,id,$5 FROM tezroq.attributes WHERE organization_id=$1 AND store_id=$2 AND name=$3`, w.org, w.shop, k, variant, v.Options[k])
		if err != nil {
			return err
		}
	}
	return nil
}

// Copy preserves image links and options. New SKUs use the supplied prefix and barcodes are cleared.
func (w Writer) Copy(ctx context.Context, id, prefix string) (string, error) {
	var p Product
	err := w.tx.QueryRow(ctx, `SELECT category_id,name,unit,ARRAY(SELECT media_id::text FROM tezroq.product_media WHERE product_id=$1)
 FROM tezroq.products WHERE id=$1`, id).Scan(&p.Category, &p.Name, &p.Unit, &p.Images)
	if err != nil {
		return "", err
	}
	rows, err := w.tx.Query(ctx, "SELECT sku,combination FROM tezroq.variants WHERE product_id=$1", id)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	for rows.Next() {
		var sku string
		var pairs []string
		if err := rows.Scan(&sku, &pairs); err != nil {
			return "", err
		}
		v := Variant{SKU: prefix + sku, Options: map[string]string{}}
		for i := 0; i < len(pairs); i += 2 {
			v.Options[pairs[i]] = pairs[i+1]
		}
		p.Variants = append(p.Variants, v)
	}
	if err := rows.Err(); err != nil {
		return "", err
	}
	return w.Create(ctx, p)
}

func (w Writer) Transition(ctx context.Context, id, status string) error {
	tag, err := w.tx.Exec(ctx, `UPDATE tezroq.products SET status=$2 WHERE id=$1 AND
 ((status='draft' AND $2='published') OR (status IN ('draft','published') AND $2='archived'))`, id, status)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		return pgx.ErrNoRows
	}
	return nil
}

// Saleable checks a direct variant link under the current transaction's store scope.
func Saleable(ctx context.Context, tx pgx.Tx, variant string) (bool, error) {
	var ok bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.variants v JOIN tezroq.products p
 ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id)
 WHERE v.id=$1 AND p.status='published')`, variant).Scan(&ok)
	return ok, err
}
