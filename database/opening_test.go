package database

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func parseVersion(t *testing.T, body string) string {
	t.Helper()
	var row struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal([]byte(body), &row); err != nil || row.Version == "" {
		t.Fatalf("no version in %s", body)
	}
	return row.Version
}

// checkOpening takes a new store from the setup to its first sale: the price
// rule (B04), the pickup point (A02) and the conditions of the opening. The
// store is closed and has a direct draft of the sales terms.
func checkOpening(t *testing.T, owner, shop, slug string,
	call func(user, method, path, body string, want int, contains ...string) string,
	patch func(path, body string, want int, contains ...string)) {
	t.Helper()
	seat := "stores/" + shop
	created := func(path, body string) string {
		t.Helper()
		var row struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal([]byte(call(owner, "POST", seat+path, body, 201)), &row); err != nil || row.ID == "" {
			t.Fatal("no ID", err)
		}
		return row.ID
	}
	revision := 1
	settings := func(open bool, want int, contains ...string) {
		t.Helper()
		call(owner, "PATCH", seat+"/settings", fmt.Sprintf(`{"expected_version":%d,"schema_version":1,"layers":{"storefront":{"color":"#b83a14","open":%t,"require_name":true,"require_phone":true,"pickup_address":"Navoiy 1","pickup_hours":"09:00-18:00"}}}`, revision, open), want, contains...)
		if want == 200 {
			revision++
		}
	}
	settings(true, 422, "STORE_NOT_READY", `"field":"product"`)

	// A direct store cannot publish a product without a price. Zero is no price.
	product := created("/products", `{"category":"`+created("/categories", `{"name":"Tortlar"}`)+`","name":"Tort","sku":"T","unit":"dona"}`)
	item := seat + "/products/" + product
	var row struct {
		Variants []struct {
			ID string `json:"id"`
		} `json:"variants"`
	}
	if err := json.Unmarshal([]byte(call(owner, "GET", item, "", 200, `"active":true`)), &row); err != nil || len(row.Variants) != 1 {
		t.Fatal("no variant", err)
	}
	variant := seat + "/variants/" + row.Variants[0].ID
	patch(item, `{"status":"published"}`, 409, "PRICE_REQUIRED")
	patch(variant, `{"price_minor":"0"}`, 200)
	patch(item, `{"status":"published"}`, 409, "PRICE_REQUIRED")
	call(owner, "GET", item, "", 200, `"status":"draft"`)
	settings(true, 422, `"field":"product"`)
	patch(variant, `{"price_minor":"4500000"}`, 200)
	patch(item, `{"status":"published"}`, 200)
	patch(variant, `{"price_minor":"0"}`, 409, "PRICE_REQUIRED")

	// The draft of the setup is not a term of sale yet.
	settings(true, 422, "STORE_NOT_READY", `"field":"sales_policy"`)
	settings(false, 200)
	call(owner, "PUT", seat+"/sales-policy/draft", `{"expected_version":1,"terms":{"path":"direct","pickup":true,"payments":[{"method":"cash","timing":"receipt","fulfillments":["pickup"]}]}}`, 200, `"issues":[]`, `"choices":{"delivery":false,"payments":[{"method":"cash","on_receipt":true,"prepaid":false,"issue":""}`)
	call(owner, "POST", seat+"/sales-policy/activate", `{"expected_version":2}`, 200)
	settings(true, 200)
	call(owner, "GET", "shop/"+slug, "", 200, `"open":true`, `"address":"Navoiy 1"`)

	// Buyers see only the active variants. A new variant needs a price too.
	call(owner, "POST", seat+"/variants", `{"product_id":"`+product+`","sku":"T-2","options":{"Vazn":"2 kg"}}`, 409, "PRICE_REQUIRED")
	second := seat + "/variants/" + created("/variants", `{"product_id":"`+product+`","sku":"T-2","options":{"Vazn":"2 kg"},"price_minor":"9000000"}`)
	public := []string{"shop/" + slug + "/products", "shop/" + slug + "/products/" + product}
	for _, path := range public {
		call(owner, "GET", path, "", 200, "9000000", "4500000")
	}
	patch(second, `{"active":false}`, 200)
	for _, path := range public {
		if body := call(owner, "GET", path, "", 200, "4500000"); strings.Contains(body, "9000000") {
			t.Fatalf("a buyer sees a variant that is not active: %s", body)
		}
	}
	call(owner, "GET", item, "", 200, `"active":false`, "9000000")
	patch(second, `{"active":true}`, 200)
	call(owner, "GET", public[0], "", 200, "9000000")

	// A quote store can show the product without a price. It cannot go back to
	// direct orders until each product has one.
	call(owner, "PUT", seat+"/sales-policy/draft", `{"expected_version":2,"terms":{"path":"quote","consultation":true}}`, 200)
	call(owner, "POST", seat+"/sales-policy/activate", `{"expected_version":3}`, 200)
	patch(second, `{"price_minor":"0"}`, 200)
	call(owner, "PUT", seat+"/sales-policy/draft", `{"expected_version":3,"terms":{"path":"direct","pickup":true,"payments":[{"method":"cash","timing":"receipt","fulfillments":["pickup"]}]}}`, 200, "PRICE_REQUIRED")
	call(owner, "POST", seat+"/sales-policy/activate", `{"expected_version":4}`, 422, "POLICY_NOT_READY", "PRICE_REQUIRED")
	settings(false, 200)
	settings(true, 200)
}
