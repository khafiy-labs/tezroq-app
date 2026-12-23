package catalog

import (
	"context"
	"strconv"

	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// ShowcaseProduct is a public list item with its lowest variant price and first image.
type ShowcaseProduct struct {
	PublicProduct
	Price  *Money `json:"price"`
	Varies bool   `json:"price_varies"`
	Image  string `json:"image_url"`
	media  string
}

func (a Writer) showcase(ctx context.Context, page Page) (Page, error) {
	ids := make([]string, len(page.Items))
	for i, item := range page.Items {
		ids[i] = item.(PublicProduct).ID
	}
	rows, err := a.tx.Query(ctx, `SELECT p.id::text,s.currency,min(v.price_minor),max(v.price_minor),
 coalesce((SELECT m.media_id::text FROM tezroq.product_media m
 WHERE m.organization_id=$1 AND m.store_id=$2 AND m.product_id=p.id ORDER BY m.id LIMIT 1),'')
 FROM tezroq.products p JOIN tezroq.stores s ON (s.organization_id,s.id)=(p.organization_id,p.store_id)
 LEFT JOIN tezroq.variants v ON (v.organization_id,v.store_id,v.product_id)=(p.organization_id,p.store_id,p.id)
 WHERE p.organization_id=$1 AND p.store_id=$2 AND p.id=ANY($3::text[]::uuid[])
 GROUP BY p.id,s.currency`, a.org, a.shop, ids)
	if err != nil {
		return Page{}, err
	}
	defer rows.Close()
	found := make(map[string]ShowcaseProduct, len(ids))
	for rows.Next() {
		var id, currency string
		var low, high *int64
		var p ShowcaseProduct
		if err := rows.Scan(&id, &currency, &low, &high, &p.media); err != nil {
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
			p := item.(ShowcaseProduct)
			p.Image = a.sign(ctx, media, p.media, ".png")
			v.Items[i] = p
		}
	case result:
		urls := []string{}
		images, _ := v["images"].([]any)
		for _, image := range images {
			id, _ := image.(string)
			if url := a.sign(ctx, media, id, ""); url != "" {
				urls = append(urls, url)
			}
		}
		v["image_urls"] = urls
	}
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
	if media == nil || id == "" {
		return ""
	}
	url, err := media.URL(ctx, a.org+"/"+a.shop+"/"+id+suffix)
	if err != nil {
		return ""
	}
	return url
}
