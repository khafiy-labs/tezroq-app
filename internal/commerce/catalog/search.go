package catalog

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type Search struct {
	Query, Category, Status, Cursor string
	OldestFirst                     bool
	Limit                           int
	// Stock is "low" for a product with a variant of one unit or less, or "out"
	// for a product without available stock. It needs Stocked.
	Stock string
	// Stocked adds the available stock of all warehouses to the seller list.
	Stocked bool
}

type PublicProduct struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category_id"`
	Unit     string `json:"unit"`
}
type SellerProduct struct {
	PublicProduct
	Status string `json:"status"`
	// Price is the lowest variant price, or nil when no variant has a price.
	Price  *Money `json:"price"`
	Varies bool   `json:"price_varies"`
	Image  string `json:"image_url"`
	// SKU belongs to the first variant.
	SKU      string `json:"sku"`
	Variants int    `json:"variant_count"`
	// Available is nil when the member cannot read the stock of the whole store.
	Available *string `json:"available"`
	media     string
}
type Money struct {
	Amount   string `json:"amount_minor"`
	Currency string `json:"currency"`
}
type CostProduct struct {
	SellerProduct
	Cost *Money `json:"cost"`
}
type Page struct {
	Items []any  `json:"items"`
	Next  string `json:"next_cursor"`
}
type position struct {
	Created time.Time
	ID      string
	Oldest  bool
}

var ErrSearch = errors.New("invalid catalog search")

// Public searches the transaction's already resolved storefront scope.
func Public(ctx context.Context, tx pgx.Tx, org, shop string, q Search) (Page, error) {
	if q.Status != "" && q.Status != "published" {
		return Page{}, ErrSearch
	}
	q.Status = "published"
	return search(ctx, tx, org, shop, q, false, false)
}

func Seller(ctx context.Context, tx pgx.Tx, actor, org, shop string, q Search) (Page, error) {
	if err := store.Scope(ctx, tx, actor, org, shop); err != nil {
		return Page{}, err
	}
	m, err := access.Load(ctx, tx, org, shop, actor)
	if err != nil {
		return Page{}, err
	}
	if !m.Allows(access.CatalogRead) {
		return Page{}, errors.New("catalog.read required")
	}
	q.Stocked = m.Permissions[access.InventoryRead] == access.ScopeStore
	return search(ctx, tx, org, shop, q, true, m.Allows(access.ProductCostRead))
}

func search(ctx context.Context, tx pgx.Tx, org, shop string, q Search, seller, cost bool) (Page, error) {
	if q.Limit == 0 {
		q.Limit = 25
	}
	if q.Limit < 1 || q.Limit > 100 {
		return Page{}, ErrSearch
	}
	if q.Stock != "" && (!seller || !q.Stocked || q.Stock != "low" && q.Stock != "out") {
		return Page{}, ErrSearch
	}
	var after *time.Time
	var id *string
	if q.Cursor != "" {
		b, err := base64.RawURLEncoding.DecodeString(q.Cursor)
		var p position
		if err != nil || json.Unmarshal(b, &p) != nil || p.Created.IsZero() || len(p.ID) != 36 || p.Oldest != q.OldestFirst {
			return Page{}, ErrSearch
		}
		after, id = &p.Created, &p.ID
	}
	op, dir := "<", " DESC"
	if q.OldestFirst {
		op, dir = ">", " ASC"
	}
	rows, err := tx.Query(ctx, `SELECT id,name,category_id,unit,status,created_at,
 CASE WHEN $9 THEN cost_minor END,price.low,price.high,
 (SELECT s.currency FROM tezroq.stores s WHERE s.organization_id=$1 AND s.id=$2),
 CASE WHEN $10 THEN (SELECT m.media_id::text FROM tezroq.product_media m
 WHERE (m.organization_id,m.store_id,m.product_id)=(p.organization_id,p.store_id,p.id) ORDER BY m.id LIMIT 1) END,
 price.sku,price.variants,stock.available::text
 FROM tezroq.products p LEFT JOIN LATERAL (
 SELECT min(v.price_minor) FILTER (WHERE v.active) AS low,max(v.price_minor) FILTER (WHERE v.active) AS high,(array_agg(v.sku ORDER BY v.id))[1] AS sku,count(*)::int AS variants FROM tezroq.variants v
 WHERE $10 AND (v.organization_id,v.store_id,v.product_id)=(p.organization_id,p.store_id,p.id)
 ) price ON true
 LEFT JOIN LATERAL (
 SELECT coalesce(sum(x.available),0) AS available,min(x.available) AS least FROM (
 SELECT coalesce(sum(b.on_hand-b.reserved),0) AS available FROM tezroq.variants v
 LEFT JOIN tezroq.stock_balances b ON (b.organization_id,b.store_id,b.variant_id)=(v.organization_id,v.store_id,v.id)
 WHERE (v.organization_id,v.store_id,v.product_id)=(p.organization_id,p.store_id,p.id) AND v.active GROUP BY v.id) x
 ) stock ON $11
 WHERE organization_id=$1 AND store_id=$2
 AND ($3::text='' OR status=$3)
 AND ($4::text='' OR category_id IN (
 WITH RECURSIVE inside AS (
 SELECT c.id FROM tezroq.categories c WHERE c.organization_id=$1 AND c.store_id=$2 AND c.id::text=$4
 UNION
 SELECT c.id FROM tezroq.categories c JOIN inside i ON c.parent_id=i.id WHERE c.organization_id=$1 AND c.store_id=$2
 ) SELECT id FROM inside))
 AND (strpos(lower(name),lower($5))>0 OR $10 AND EXISTS (SELECT FROM tezroq.variants v
 WHERE (v.organization_id,v.store_id,v.product_id)=(p.organization_id,p.store_id,p.id)
 AND (strpos(lower(v.sku),lower($5))>0 OR lower(v.barcode)=lower($5))))
 AND ($12='' OR $12='low' AND coalesce(stock.least,0)<=1 OR $12='out' AND stock.available<=0)
 AND ($6::timestamptz IS NULL OR (created_at,id) `+op+` ($6,$7::uuid))
 ORDER BY created_at`+dir+`,id`+dir+` LIMIT $8`, org, shop, q.Status, q.Category, q.Query, after, id, q.Limit+1, cost, seller, q.Stocked, q.Stock)
	if err != nil {
		return Page{}, err
	}
	defer rows.Close()
	page := Page{Items: []any{}}
	var last position
	for rows.Next() {
		if len(page.Items) == q.Limit {
			b, err := json.Marshal(last)
			if err != nil {
				return Page{}, err
			}
			page.Next = base64.RawURLEncoding.EncodeToString(b)
			break
		}
		var s SellerProduct
		var amount, low, high *int64
		var currency string
		var media, sku *string
		if err := rows.Scan(&s.ID, &s.Name, &s.Category, &s.Unit, &s.Status, &last.Created, &amount, &low, &high, &currency, &media, &sku, &s.Variants, &s.Available); err != nil {
			return Page{}, err
		}
		if media != nil {
			s.media = *media
		}
		if sku != nil {
			s.SKU = *sku
		}
		if low != nil {
			s.Price = &Money{strconv.FormatInt(*low, 10), currency}
			s.Varies = *low != *high
		}
		last.ID, last.Oldest = s.ID, q.OldestFirst
		page.Items = append(page.Items, project(s, amount, seller, cost))
	}
	return page, rows.Err()
}

func project(s SellerProduct, amount *int64, seller, cost bool) any {
	if !seller {
		return s.PublicProduct
	}
	if !cost {
		return s
	}
	p := CostProduct{SellerProduct: s}
	if amount != nil {
		p.Cost = &Money{strconv.FormatInt(*amount, 10), "UZS"}
	}
	return p
}
