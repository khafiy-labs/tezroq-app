package catalog

import (
	"context"
	"encoding/json"
	"strconv"

	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// ShowcaseProduct is a public list item with its lowest variant price and first
// image. The other fields let the buyer app open the product without a wait.
type ShowcaseProduct struct {
	PublicProduct
	Price           *Money          `json:"price"`
	Varies          bool            `json:"price_varies"`
	Image           string          `json:"image_url"`
	Images          []string        `json:"image_urls"`
	Variants        json.RawMessage `json:"variants"`
	Description     string          `json:"description"`
	Characteristics json.RawMessage `json:"characteristics"`
	media           []string
}

// ShowcaseCategory is a category that a buyer can open.
type ShowcaseCategory struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Parent *string `json:"parent_id"`
	Image  string  `json:"image_url"`
	media  string
}

// showcaseCategories lists the categories with published products and their parents.
func (a Writer) showcaseCategories(ctx context.Context) (Page, error) {
	rows, err := a.tx.Query(ctx, `WITH RECURSIVE used AS (
 SELECT c.id,c.parent_id FROM tezroq.categories c WHERE c.organization_id=$1 AND c.store_id=$2
 AND EXISTS (SELECT 1 FROM tezroq.products p WHERE (p.organization_id,p.store_id,p.category_id)=(c.organization_id,c.store_id,c.id) AND p.status='published')
 UNION
 SELECT c.id,c.parent_id FROM tezroq.categories c JOIN used u ON c.id=u.parent_id WHERE c.organization_id=$1 AND c.store_id=$2
 )
 SELECT id::text,name,parent_id::text,coalesce(media_id::text,'') FROM tezroq.categories
 WHERE organization_id=$1 AND store_id=$2 AND id IN (SELECT id FROM used)
 ORDER BY lower(name),id LIMIT 200`, a.org, a.shop)
	if err != nil {
		return Page{}, err
	}
	defer rows.Close()
	page := Page{Items: []any{}}
	for rows.Next() {
		var c ShowcaseCategory
		if err := rows.Scan(&c.ID, &c.Name, &c.Parent, &c.media); err != nil {
			return Page{}, err
		}
		page.Items = append(page.Items, c)
	}
	return page, rows.Err()
}

func (a Writer) showcase(ctx context.Context, page Page) (Page, error) {
	ids := make([]string, len(page.Items))
	for i, item := range page.Items {
		ids[i] = item.(PublicProduct).ID
	}
	rows, err := a.tx.Query(ctx, `SELECT p.id::text,s.currency,min(v.price_minor),max(v.price_minor),
 ARRAY(SELECT m.media_id::text FROM tezroq.product_media m
 WHERE m.organization_id=$1 AND m.store_id=$2 AND m.product_id=p.id ORDER BY m.id),
 coalesce(jsonb_agg(jsonb_build_object('id',v.id,'combination',v.combination,'price_minor',v.price_minor::text) ORDER BY v.id)
 FILTER (WHERE v.id IS NOT NULL),'[]'),p.description,p.characteristics
 FROM tezroq.products p JOIN tezroq.stores s ON (s.organization_id,s.id)=(p.organization_id,p.store_id)
 LEFT JOIN tezroq.variants v ON (v.organization_id,v.store_id,v.product_id)=(p.organization_id,p.store_id,p.id) AND v.active
 WHERE p.organization_id=$1 AND p.store_id=$2 AND p.id=ANY($3::text[]::uuid[])
 GROUP BY p.id,s.currency,p.description,p.characteristics`, a.org, a.shop, ids)
	if err != nil {
		return Page{}, err
	}
	defer rows.Close()
	found := make(map[string]ShowcaseProduct, len(ids))
	for rows.Next() {
		var id, currency string
		var low, high *int64
		var p ShowcaseProduct
		if err := rows.Scan(&id, &currency, &low, &high, &p.media, &p.Variants, &p.Description, &p.Characteristics); err != nil {
			return Page{}, err
		}
		if low != nil {
			p.Price = &Money{strconv.FormatInt(*low, 10), currency}
			p.Varies = *low != *high
		}
		found[id] = p
	}
	if err := rows.Err(); err != nil {
		return Page{}, err
	}
	for i, item := range page.Items {
		p := found[ids[i]]
		p.PublicProduct = item.(PublicProduct)
		page.Items[i] = p
	}
	return page, nil
}

// signImages runs after the transaction because signing can contact the object
// store. A product without a reachable image stays visible.
func (a Writer) signImages(ctx context.Context, media store.Objects, out any) {
	switch v := out.(type) {
	case Page:
		for i, item := range v.Items {
			switch p := item.(type) {
			case ShowcaseProduct:
				if len(p.media) > 0 {
					p.Image = a.sign(ctx, media, p.media[0], ".png")
				}
				p.Images = a.signAll(ctx, media, p.media)
				v.Items[i] = p
			case SellerProduct:
				p.Image = a.sign(ctx, media, p.media, ".png")
				v.Items[i] = p
			case CostProduct:
				p.Image = a.sign(ctx, media, p.media, ".png")
				v.Items[i] = p
			case ShowcaseCategory:
				p.Image = a.sign(ctx, media, p.media, ".png")
				v.Items[i] = p
			}
		}
	case result:
		images, _ := v["images"].([]any)
		ids := make([]string, len(images))
		for i, image := range images {
			ids[i], _ = image.(string)
		}
		v["image_urls"] = a.signAll(ctx, media, ids)
	}
}

func (a Writer) signAll(ctx context.Context, media store.Objects, ids []string) []string {
	urls := []string{}
	for _, id := range ids {
		if url := a.sign(ctx, media, id, ""); url != "" {
			urls = append(urls, url)
		}
	}
	return urls
}

// signCategories adds a preview URL to one category or to a page of them.
func (a Writer) signCategories(ctx context.Context, media store.Objects, out any) {
	page, _ := out.(result)
	items, ok := page["items"].([]result)
	if !ok {
		items = []result{page}
	}
	for _, item := range items {
		id, _ := item["media_id"].(string)
		item["image_url"] = a.sign(ctx, media, id, ".png")
	}
}

// sign returns an address that the browser can load, or an empty text.
func (a Writer) sign(ctx context.Context, media store.Objects, id, suffix string) string {
	return store.SignedURL(ctx, media, a.org, a.shop, id, suffix)
}
