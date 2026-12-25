package catalog

import (
	"context"
	"encoding/json"
	"strconv"

	"github.com/khafiy-labs/tezroq-app/database/dbsql"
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
func (a Writer) showcaseCategories(ctx context.Context, locale string) (Page, error) {
	rows, err := dbsql.New(a.tx).ListShowcaseCategories(ctx, dbsql.ListShowcaseCategoriesParams{
		OrganizationID: a.org, StoreID: a.shop, Locale: locale,
	})
	if err != nil {
		return Page{}, err
	}
	page := Page{Items: []any{}}
	for _, row := range rows {
		var parent *string
		if row.ParentID != "" {
			parent = &row.ParentID
		}
		page.Items = append(page.Items, ShowcaseCategory{ID: row.ID, Name: row.Name, Parent: parent, media: row.Media})
	}
	return page, nil
}

// Localized seller names are display-only; the saved name remains unchanged
// for versioned edits and all previous clients.
func (a Writer) localizeCategories(ctx context.Context, out any, locale string) (any, error) {
	if locale != "ru" && locale != "uz-Latn" {
		return out, nil
	}
	rows, err := dbsql.New(a.tx).ListLocalizedStarterNames(ctx, dbsql.ListLocalizedStarterNamesParams{
		OrganizationID: a.org, StoreID: a.shop, Locale: locale,
	})
	if err != nil {
		return nil, err
	}
	names := map[string]string{}
	for _, row := range rows {
		names[row.ID] = row.DisplayName
	}
	page, _ := out.(result)
	items, ok := page["items"].([]result)
	if !ok {
		items = []result{page}
	}
	for _, item := range items {
		if id, ok := item["id"].(string); ok {
			if name, ok := names[id]; ok {
				item["display_name"] = name
			}
		}
	}
	return out, nil
}

func (a Writer) showcase(ctx context.Context, page Page) (Page, error) {
	ids := make([]string, len(page.Items))
	for i, item := range page.Items {
		ids[i] = item.(PublicProduct).ID
	}
	rows, err := dbsql.New(a.tx).ListShowcase(ctx, dbsql.ListShowcaseParams{OrganizationID: a.org, StoreID: a.shop, IDs: ids})
	if err != nil {
		return Page{}, err
	}
	found := make(map[string]ShowcaseProduct, len(ids))
	for _, row := range rows {
		p := ShowcaseProduct{Variants: row.Variants, Description: row.Description, Characteristics: row.Characteristics, media: row.Media}
		// Zero means that no variant has a price.
		if row.Low > 0 {
			p.Price = &Money{strconv.FormatInt(row.Low, 10), row.Currency}
			p.Varies = row.Low != row.High
		}
		found[row.ID] = p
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
