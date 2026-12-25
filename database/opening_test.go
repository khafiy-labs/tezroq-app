package database

import (
	"encoding/json"
	"fmt"
	"net/http"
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
func checkOpening(t *testing.T, router http.Handler, owner, shop, slug string, exec func(sql string),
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
	settings(true, 422, "INVALID_CONFIG", `"field":"open"`)
	// The state has its own versions. A new store is a draft.
	version := 0
	state := func(next string, want int, contains ...string) {
		t.Helper()
		call(owner, "POST", seat+"/sales-state", fmt.Sprintf(`{"expected_version":%d,"state":"%s"}`, version, next), want, contains...)
		if want == 200 {
			version++
		}
	}
	// The offer of the seller is never ready, because no feature checks it.
	unchecked := `"unchecked":["seller_terms"]`
	call(owner, "GET", seat+"/sales-state", "", 200, unchecked, `"version":0`, `"state":"draft"`, `"accepts":{"inquiries":false,"offers":false,"orders":false}`,
		`"missing":{"inquiries_only":["product","bot"],"live":["product","sales_policy","bot"]}`,
		`{"key":"messages","hidden":true,"new_work":false,"open":0}`, `{"key":"delivery","hidden":true,"new_work":false,"open":0}`)
	call(owner, "GET", "shop/"+slug, "", 200, `"state":"draft"`)
	state("live", 422, "STORE_NOT_READY", `"product"`)
	state("inquiries_only", 422, "STORE_NOT_READY")
	state("paused", 422, `"state"`)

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
	state("live", 422, `"product"`)
	patch(variant, `{"price_minor":"4500000"}`, 200)
	patch(item, `{"status":"published"}`, 200)
	patch(variant, `{"price_minor":"0"}`, 409, "PRICE_REQUIRED")

	// The draft of the setup is not a term of sale yet.
	state("live", 422, "STORE_NOT_READY", `"sales_policy"`)
	settings(false, 200)
	call(owner, "PUT", seat+"/sales-policy/draft", `{"expected_version":1,"terms":{"path":"direct","pickup":true,"payments":[{"method":"cash","timing":"receipt","fulfillments":["pickup"]}]}}`, 200, `"issues":[]`, `"choices":{"delivery":false,"payments":[{"method":"cash","on_receipt":true,"prepaid":false,"issue":""}`)
	call(owner, "POST", seat+"/sales-policy/activate", `{"expected_version":2}`, 200)
	state("live", 422, "STORE_NOT_READY", `"product"`)
	// Actual initial stock is a requirement; an artificial order is not.
	exec(`INSERT INTO tezroq.stock_balances(organization_id,store_id,warehouse_id,variant_id,on_hand)
 SELECT w.organization_id,w.store_id,w.id,v.id,5 FROM tezroq.warehouses w JOIN tezroq.variants v ON (v.organization_id,v.store_id)=(w.organization_id,w.store_id) WHERE w.store_id=$1 AND w.is_default`)
	state("live", 422, `[{"path":"bot"}]`)
	exec(`INSERT INTO tezroq.store_bots(organization_id,store_id,bot_id,username,token_cipher,menu_text,synced_at,sync_error)
 SELECT organization_id,id,9801,'opening_bot','x','Do‘kon',now(),'BOT_TOKEN_REVOKED' FROM tezroq.stores WHERE id=$1`)
	everybody := checkDraft(t, router, "setup-"+owner, slug, product, exec)
	// A revoked token is not a ready bot.
	state("live", 422, `[{"path":"bot"}]`)
	call(owner, "GET", seat+"/sales-state", "", 200, `{"key":"bot","status":"error","issues":[{"code":"BOT_TOKEN_REVOKED","path":"bot"}]`)
	exec(`UPDATE tezroq.store_bots SET sync_error='' WHERE store_id=$1`)
	state("live", 200, `"state":"live"`, `"orders":true`, `"missing":{"inquiries_only":[],"live":[]}`, unchecked)
	revision++
	call(owner, "GET", "shop/"+slug, "", 200, `"open":true`, `"address":"Navoiy 1"`)
	everybody("live")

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
	state("paused", 409, "STALE_STATE")
	version++
	state("paused", 200, `"path":"quote"`)
	everybody("paused")
	exec(`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id)
 SELECT organization_id,store_id,version+1,'inquiries_only',actor_id FROM tezroq.sales_states WHERE store_id=$1 ORDER BY version DESC LIMIT 1`)
	everybody("inquiries_only")
	// The bot is a cascade parent of its tests.
	exec(`DELETE FROM tezroq.store_bots WHERE store_id=$1`)
}
