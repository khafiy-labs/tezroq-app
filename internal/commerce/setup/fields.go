package setup

import (
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
)

// content has the fields of one section of the draft. A field is a pointer, so
// a text that the owner deleted differs from a field that nobody touched.
type content interface{ check(c *checker) }

type rule struct {
	// limit is the size of the values in bytes, in the request and in the table.
	// jsonb adds a space after each comma and colon, so the text in the table is at
	// most 4/3 of it. The sum must stay below the CHECK of opening_drafts.
	limit int
	empty func() content
}

// contents is the fixed list of sections. Add a field to its struct, to its
// check and to contracts/openapi/setup.yaml. Never add a field for a token.
var contents = map[string]rule{
	stepStore:    {4 << 10, func() content { return new(storeValues) }},
	stepProduct:  {32 << 10, func() content { return new(productValues) }},
	stepSales:    {8 << 10, func() content { return new(salesValues) }},
	stepTelegram: {2 << 10, func() content { return new(telegramValues) }},
}

type storeValues struct {
	Name        *string `json:"name,omitzero"`
	Industry    *string `json:"industry,omitzero"`
	Preparation *string `json:"preparation,omitzero"`
	Variants    *bool   `json:"variants,omitzero"`
	Date        *bool   `json:"date,omitzero"`
	Purchase    *string `json:"purchase,omitzero"`
	Address     *string `json:"address,omitzero"`
	// Logo is empty when the owner removed the saved logo.
	Logo *string `json:"logo_media,omitzero"`
}

func (v *storeValues) check(c *checker) {
	c.text("name", v.Name, 120)
	c.text("address", v.Address, 63)
	c.id("logo_media", v.Logo)
	text := func(p *string) string {
		if p == nil {
			return ""
		}
		return *p
	}
	answers := organization.Answers{Industry: text(v.Industry), Preparation: text(v.Preparation), Purchase: text(v.Purchase)}
	c.wrong = append(c.wrong, answers.Invalid()...)
}

type productValues struct {
	// RequestKey is the Idempotency-Key of the request that creates the product.
	RequestKey *string `json:"request_key,omitzero"`
	// Product is the saved product that the owner changes.
	Product         *string          `json:"product_id,omitzero"`
	Name            *string          `json:"name,omitzero"`
	Category        *string          `json:"category,omitzero"`
	Unit            *string          `json:"unit,omitzero"`
	Price           *string          `json:"price,omitzero"`
	Stock           *string          `json:"stock,omitzero"`
	Warehouse       *string          `json:"warehouse,omitzero"`
	Description     *string          `json:"description,omitzero"`
	SKU             *string          `json:"sku,omitzero"`
	Barcode         *string          `json:"barcode,omitzero"`
	Images          []string         `json:"images,omitzero"`
	Characteristics []characteristic `json:"characteristics,omitzero"`
	Extras          []extra          `json:"extras,omitzero"`
	Variants        *variants        `json:"variants,omitzero"`
}
type characteristic struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}
type extra struct {
	Name    string `json:"name"`
	Price   string `json:"price"`
	PerLine bool   `json:"per_line"`
}
type variants struct {
	On         bool        `json:"on"`
	Attributes []attribute `json:"attributes"`
	// Edits has the changed cells by the key of the row.
	Edits map[string]variantEdit `json:"edits"`
}
type attribute struct {
	Key    string   `json:"key"`
	Name   string   `json:"name"`
	Values []string `json:"values"`
}
type variantEdit struct {
	Off     *bool   `json:"off,omitzero"`
	SKU     *string `json:"sku,omitzero"`
	Barcode *string `json:"barcode,omitzero"`
	Price   *string `json:"price,omitzero"`
	Stock   *string `json:"stock,omitzero"`
}

func (v *productValues) check(c *checker) {
	for name, id := range map[string]*string{"request_key": v.RequestKey, "product_id": v.Product, "category": v.Category, "warehouse": v.Warehouse} {
		c.id(name, id)
	}
	for name, text := range map[string]*string{"price": v.Price, "stock": v.Stock, "unit": v.Unit} {
		c.text(name, text, 40)
	}
	c.text("name", v.Name, 500)
	c.text("description", v.Description, 5000)
	c.text("sku", v.SKU, 200)
	c.text("barcode", v.Barcode, 200)
	for _, id := range v.Images {
		c.id("images", &id)
	}
	for _, x := range v.Characteristics {
		c.text("characteristics", &x.Name, 100)
		c.text("characteristics", &x.Value, 500)
	}
	for _, x := range v.Extras {
		c.text("extras", &x.Name, 200)
		c.text("extras", &x.Price, 40)
	}
	if v.Variants == nil {
		return
	}
	for _, x := range v.Variants.Attributes {
		c.text("variants", &x.Key, 200)
		c.text("variants", &x.Name, 200)
		for _, value := range x.Values {
			c.text("variants", &value, 200)
		}
	}
	for key, x := range v.Variants.Edits {
		c.text("variants", &key, 1000)
		for _, text := range []*string{x.SKU, x.Barcode, x.Price, x.Stock} {
			c.text("variants", text, 200)
		}
	}
}

type salesValues struct {
	Pickup   *bool     `json:"pickup,omitzero"`
	Delivery *bool     `json:"delivery,omitzero"`
	Address  *string   `json:"pickup_address,omitzero"`
	Hours    *string   `json:"pickup_hours,omitzero"`
	Mode     *string   `json:"delivery_mode,omitzero"`
	Price    *string   `json:"delivery_price,omitzero"`
	Payments []payment `json:"payments,omitzero"`
}

// payment is one method for one way to receive an order. An empty timing means
// that the owner does not take it.
type payment struct {
	Fulfillment string `json:"fulfillment"`
	Method      string `json:"method"`
	Timing      string `json:"timing"`
	Percent     string `json:"percent"`
	Amount      string `json:"amount_minor"`
}

func (v *salesValues) check(c *checker) {
	c.text("pickup_address", v.Address, 200)
	c.text("pickup_hours", v.Hours, 100)
	if v.Mode != nil {
		c.one("delivery_mode", *v.Mode, "", "free", "fixed")
	}
	c.text("delivery_price", v.Price, 25)
	for _, p := range v.Payments {
		c.one("payments", p.Fulfillment, "pickup", "delivery")
		c.one("payments", p.Method, "cash", "transfer", "click")
		c.one("payments", p.Timing, "", "receipt", "full", "advance")
		c.text("payments", &p.Percent, 2)
		c.text("payments", &p.Amount, 20)
	}
}

// telegramValues has no field for a token.
type telegramValues struct {
	// Mode tells whether the owner creates a bot or connects an old one.
	Mode     *string `json:"mode,omitzero"`
	Name     *string `json:"name,omitzero"`
	Username *string `json:"username,omitzero"`
}

func (v *telegramValues) check(c *checker) {
	if v.Mode != nil {
		c.one("mode", *v.Mode, "new", "existing")
	}
	c.text("name", v.Name, 64)
	c.text("username", v.Username, 33)
}

var (
	uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	// A bot token that the owner put in a wrong field.
	tokenPattern = regexp.MustCompile(`[0-9]{5,}:[A-Za-z0-9_-]{30,}`)
)

// checker collects the names of the wrong fields. The values can be incomplete,
// because the steps check them again before they become real data.
type checker struct{ wrong []string }

func (c *checker) refuse(field string, bad bool) {
	if bad {
		c.wrong = append(c.wrong, field)
	}
}

func (c *checker) text(field string, value *string, limit int) {
	if value == nil {
		return
	}
	control := func(r rune) bool { return unicode.IsControl(r) && !strings.ContainsRune("\n\r\t", r) }
	c.refuse(field, utf8.RuneCountInString(*value) > limit || strings.ContainsFunc(*value, control) || tokenPattern.MatchString(*value))
}

func (c *checker) id(field string, value *string) {
	c.refuse(field, value != nil && *value != "" && !uuidPattern.MatchString(*value))
}

func (c *checker) one(field, value string, known ...string) {
	c.refuse(field, !slices.Contains(known, value))
}
