package cart

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

func TestBuyerOrderCheck(t *testing.T) {
	const line = `"lines":[{"variant_id":"v","quantity":"1"}]`
	strict := store.Shop{RequireName: true, RequirePhone: true}
	for _, c := range []struct {
		shop store.Shop
		body string
		// want is the rejected path, or the contact after ":".
		want string
	}{
		{strict, `{}`, "lines"},
		{strict, `{` + line + `,"name":" ","phone":"901234567"}`, "name"},
		{strict, `{` + line + `,"name":"Ali"}`, "phone"},
		{strict, `{` + line + `,"name":"Ali","phone":"12"}`, "phone"},
		{strict, `{` + line + `,"name":" Ali ","phone":"90 123 45 67"}`, ":Ali, +998901234567"},
		{store.Shop{}, `{` + line + `}`, ":Telegram"},
		{store.Shop{}, `{` + line + `,"delivery":{"address":"Chilonzor"}}`, "phone"},
		{store.Shop{}, `{` + line + `,"delivery":{"address":" "},"phone":"901234567"}`, "delivery.address"},
		{store.Shop{}, `{` + line + `,"delivery":{"address":"Chilonzor"},"recipient":{"name":"Vali","phone":"901234567"}}`, ":Telegram"},
		{store.Shop{}, `{` + line + `,"recipient":{"name":"Vali"}}`, "recipient.phone"},
		{store.Shop{}, `{` + line + `,"comment":"` + strings.Repeat("a", 1001) + `"}`, "comment"},
		{store.Shop{}, `{` + line + `,"comment":"a\u0000"}`, "comment"},
	} {
		var b buyerOrder
		if err := json.Unmarshal([]byte(c.body), &b); err != nil {
			t.Fatal(err)
		}
		err := b.check(c.shop)
		var rejected buyerError
		if contact, ok := strings.CutPrefix(c.want, ":"); ok {
			if err != nil || b.contact() != contact {
				t.Errorf("%s: contact %q, error %v", c.body, b.contact(), err)
			}
		} else if !errors.As(err, &rejected) || rejected.status != 422 || rejected.fields[0].(result)["path"] != c.want {
			t.Errorf("%s: got %v, want %s rejected", c.body, err, c.want)
		}
	}
}

func TestBuyerFailure(t *testing.T) {
	for _, c := range []struct {
		err    error
		status int
		code   string
	}{
		{pgx.ErrNoRows, 404, "NOT_FOUND"},
		{ErrConflict, 409, "IDEMPOTENCY_KEY_REUSED"},
		{ErrConfig, 409, "PRICE_CHANGED"},
		{fmt.Errorf("wrapped: %w", pricing.ErrPriceChanged), 409, "PRICE_CHANGED"},
		{inventory.ErrStock, 409, "INSUFFICIENT_STOCK"},
		{errPaymentOption, 409, "PAYMENT_METHOD_UNAVAILABLE"},
		{errFulfillmentOption, 409, "FULFILLMENT_UNAVAILABLE"},
		{errOfferChanged, 409, "SALES_TERMS_CHANGED"},
		{errQuotePath, 409, "QUOTE_REQUIRED"},
		{errors.New("secret detail"), 500, "INTERNAL_ERROR"},
	} {
		if got := buyerFailure(c.err); got.status != c.status || got.code != c.code {
			t.Errorf("%v: got %d %s", c.err, got.status, got.code)
		}
	}
}
