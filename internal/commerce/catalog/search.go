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
	return search(ctx, tx, org, shop, q, true, m.Allows(access.ProductCostRead))
}

func search(ctx context.Context, tx pgx.Tx, org, shop string, q Search, seller, cost bool) (Page, error) {
	if q.Limit == 0 {
		q.Limit = 25
	}
	if q.Limit < 1 || q.Limit > 100 {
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
 (SELECT s.currency FROM tezroq.stores s WHERE s.organization_id=$1 AND s.id=$2)
 FROM tezroq.products p LEFT JOIN LATERAL (
 SELECT min(v.price_minor) AS low,max(v.price_minor) AS high FROM tezroq.variants v
 WHERE $10 AND (v.organization_id,v.store_id,v.product_id)=(p.organization_id,p.store_id,p.id)
 ) price ON true
 WHERE organization_id=$1 AND store_id=$2
 AND ($3::text='' OR status=$3)
 AND ($4::text='' OR category_id::text=$4 OR NOT $10 AND category_id IN (
 WITH RECURSIVE inside AS (
 SELECT c.id FROM tezroq.categories c WHERE c.organization_id=$1 AND c.store_id=$2 AND c.id::text=$4
 UNION
 SELECT c.id FROM tezroq.categories c JOIN inside i ON c.parent_id=i.id WHERE c.organization_id=$1 AND c.store_id=$2
 ) SELECT id FROM inside))
 AND strpos(lower(name),lower($5))>0
 AND ($6::timestamptz IS NULL OR (created_at,id) `+op+` ($6,$7::uuid))
 ORDER BY created_at`+dir+`,id`+dir+` LIMIT $8`, org, shop, q.Status, q.Category, q.Query, after, id, q.Limit+1, cost, seller)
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
		if err := rows.Scan(&s.ID, &s.Name, &s.Category, &s.Unit, &s.Status, &last.Created, &amount, &low, &high, &currency); err != nil {
			return Page{}, err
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
