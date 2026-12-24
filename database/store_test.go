package database

import (
	"context"
	"crypto/sha256"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

const (
	orgOne   = "10000000-0000-4000-8000-000000000001"
	orgTwo   = "10000000-0000-4000-8000-000000000002"
	alpha    = "20000000-0000-4000-8000-000000000001"
	beta     = "20000000-0000-4000-8000-000000000002"
	gamma    = "20000000-0000-4000-8000-000000000003"
	sellerA  = "30000000-0000-4000-8000-00000000000a"
	sellerB  = "30000000-0000-4000-8000-00000000000b"
	nobody   = "20000000-0000-4000-8000-0000000000ff"
	cookieA  = "store-seller-a"
	cookieB  = "store-seller-b"
	origin   = "https://example.org"
	noOrigin = ""
)

type signer struct{}

func (signer) Put(context.Context, string, string, []byte) error { return nil }
func (signer) Delete(context.Context, string) error              { return nil }
func (signer) URL(_ context.Context, key string) (string, error) { return "signed/" + key, nil }

func checkStore(t *testing.T, p *pgxpool.Pool, url string) {
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot inspect disposable database")
	}
	defer admin.Close(ctx)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := admin.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	session := func(cookie, email string) {
		h := sha256.Sum256([]byte(cookie))
		exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email',$2)", h[:], email)
	}
	exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,'a@example.org'),($2,'b@example.org')`, sellerA, sellerB)
	exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,'One'),($2,'Two')`, orgOne, orgTwo)
	exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES
 ($1,$3,'Alpha','alpha'),($1,$4,'Beta','beta'),($2,$5,'Gamma','gamma')`, orgOne, orgTwo, alpha, beta, gamma)
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES
 ($1,$3,$5,'owner'),($1,$4,$5,'owner'),($2,$6,$7,'owner')`, orgOne, orgTwo, alpha, beta, sellerA, gamma, sellerB)
	session(cookieA, "a@example.org")
	session(cookieB, "b@example.org")

	router := chi.NewRouter()
	store.Handler{DB: p, Origin: origin, Media: signer{}}.Register(router)
	catalog.Register(router, store.Handler{DB: p, Origin: origin, Media: signer{}})
	match := ""
	call := func(method, path, cookie, from, body string, want int) map[string]any {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("If-Match", match)
		if from != "" {
			req.Header.Set("Origin", from)
		}
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: "__Host-session", Value: cookie})
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s %s: got %d want %d: %s", method, path, body, w.Code, want, w.Body)
		}
		out := map[string]any{}
		json.Unmarshal(w.Body.Bytes(), &out)
		return out
	}
	code := func(out map[string]any) string {
		e, _ := out["error"].(map[string]any)
		return e["code"].(string) + "/" + func() string { f, _ := e["field"].(string); return f }()
	}
	switchTo := func(cookie, org, id string, want int) map[string]any {
		t.Helper()
		return call("POST", "/api/v1/session/store", cookie, origin, `{"organization_id":"`+org+`","store_id":"`+id+`"}`, want)
	}
	names := func(cookie string) (list []string) {
		t.Helper()
		for _, s := range call("GET", "/api/v1/stores", cookie, noOrigin, "", 200)["stores"].([]any) {
			x := s.(map[string]any)
			name := x["name"].(string)
			if x["active"].(bool) {
				name += "*"
			}
			list = append(list, name)
		}
		return list
	}

	// Authentication, CSRF origin and the no-store state.
	call("GET", "/api/v1/stores", "", noOrigin, "", 401)
	call("GET", "/api/v1/store", "missing", noOrigin, "", 401)
	call("POST", "/api/v1/session/store", cookieA, noOrigin, `{"organization_id":"`+orgOne+`","store_id":"`+alpha+`"}`, 403)
	if got := code(call("GET", "/api/v1/store", cookieA, noOrigin, "", 409)); got != "STORE_NOT_SELECTED/" {
		t.Fatal(got)
	}
	if got := strings.Join(names(cookieA), ","); got != "Alpha,Beta" {
		t.Fatalf("seller A stores: %s", got)
	}
	if got := strings.Join(names(cookieB), ","); got != "Gamma" {
		t.Fatalf("seller B stores: %s", got)
	}

	// Another tenant's store, an unknown store and a mismatched pair look the same.
	for _, target := range [][2]string{{orgTwo, gamma}, {orgOne, nobody}, {orgTwo, alpha}, {"bad", "id"}} {
		if got := code(switchTo(cookieA, target[0], target[1], 404)); got != "STORE_NOT_FOUND/" {
			t.Fatal(got)
		}
	}
	switchTo(cookieB, orgOne, alpha, 404)

	// Switch to Alpha: defaults come from the configuration.
	got := switchTo(cookieA, orgOne, alpha, 200)
	t.Run("catalog HTTP", func(t *testing.T) {
		defer exec("DELETE FROM tezroq.quota_usage WHERE store_id=$1", alpha)
		defer exec("DELETE FROM tezroq.outbox WHERE store_id=$1 AND kind='product.quota_consumed.v1'", alpha)
		base := "/api/v1/stores/" + alpha + "/"
		api := func(method, path, body string, want int) map[string]any {
			return call(method, base+path, cookieA, origin, body, want)
		}
		call("GET", base+"products", "", noOrigin, "", 401)
		call("POST", base+"categories", cookieA, noOrigin, "{}", 403)
		cat := api("POST", "categories", `{"name":"Apparel"}`, 201)["id"].(string)
		const cover, foreign = "40000000-0000-4000-8000-000000000002", "40000000-0000-4000-8000-000000000003"
		for id, owner := range map[string]string{cover: sellerA, foreign: sellerB} {
			exec("INSERT INTO tezroq.media(organization_id,store_id,id,owner_id,expires_at,mime) VALUES ($1,$2,$3,$4,NULL,'image/png')", orgOne, alpha, id, owner)
		}
		// The image of a category needs an upload of the same employee.
		api("POST", "categories", `{"name":"Men","media_id":"`+foreign+`"}`, 422)
		sub := "categories/" + api("POST", "categories", `{"name":"Men","parent_id":"`+cat+`","media_id":"`+cover+`"}`, 201)["id"].(string)
		signed := "signed/" + orgOne + "/" + alpha + "/" + cover + ".png"
		for _, step := range []struct {
			body, name    string
			parent, media any
			url           string
			want          int
		}{
			{`{"name":"Men 2"}`, "Men 2", cat, cover, signed, 200},
			{`{"media_id":"` + foreign + `"}`, "Men 2", cat, cover, signed, 422},
			{`{"parent_id":""}`, "Men 2", nil, cover, signed, 200},
			{`{"media_id":"","parent_id":"` + cat + `"}`, "Men 2", cat, nil, "", 200},
		} {
			match = api("GET", sub, "", 200)["version"].(string)
			api("PATCH", sub, step.body, step.want)
			got := api("GET", sub, "", 200)
			if got["name"] != step.name || got["parent_id"] != step.parent || got["media_id"] != step.media || got["image_url"] != step.url {
				t.Fatalf("%s: %v", step.body, got)
			}
		}
		if items := api("GET", "categories", "", 200)["items"].([]any); len(items) != 2 || items[0].(map[string]any)["image_url"] != "" {
			t.Fatal(items)
		}
		match = api("GET", "categories/"+cat, "", 200)["version"].(string)
		api("DELETE", "categories/"+cat, "", 422)
		match = api("GET", sub, "", 200)["version"].(string)
		api("DELETE", sub, "", 200)
		exec("DELETE FROM tezroq.media WHERE id IN ($1,$2)", cover, foreign)
		body := `{"category":"` + cat + `","name":"Shirt","sku":"shirt","unit":"pcs"}`
		id := api("POST", "products", body, 201)["id"].(string)
		api("POST", "products", body, 409)
		if len(api("GET", "products?q=shirt&limit=1", "", 200)["items"].([]any)) != 1 {
			t.Fatal("search")
		}
		attr := api("POST", "attributes", `{"name":"size"}`, 201)["id"].(string)
		match = api("GET", "attributes/"+attr, "", 200)["version"].(string)
		api("PATCH", "attributes/"+attr, `{"name":"height"}`, 200)
		match = api("GET", "attributes/"+attr, "", 200)["version"].(string)
		api("DELETE", "attributes/"+attr, "", 200)
		item := "products/" + id
		product := api("GET", item, "", 200)
		match = product["version"].(string)
		call("GET", "/api/v1/shop/alpha/"+item, "", "", "", 404)
		api("PATCH", item, `{"status":"published"}`, 409)
		exec("UPDATE tezroq.variants SET price_minor=100 WHERE product_id=$1", id)
		api("PATCH", item, `{"status":"published"}`, 200)
		// A product that was published before the price rule stays in the store.
		exec("UPDATE tezroq.variants SET price_minor=NULL WHERE product_id=$1", id)
		api("PATCH", item, `{"status":"archived"}`, 409)
		pub := call("GET", "/api/v1/shop/alpha/"+item, "", "", "", 200)
		if pub["status"] != nil || pub["cost"] != nil {
			t.Fatal("private fields")
		}
		// A missing field keeps its text and an empty one removes it.
		for _, step := range []struct {
			body, description, characteristics string
		}{
			{"", "", "[]"},
			{`{"description":" Soft\ncotton ","characteristics":[{"name":" Material ","value":"Cotton"},{"name":"Brand","value":"Atlas"}]}`, "Soft\ncotton", `[{"name":"Material","value":"Cotton"},{"name":"Brand","value":"Atlas"}]`},
			{`{"unit":"pcs"}`, "Soft\ncotton", `[{"name":"Material","value":"Cotton"},{"name":"Brand","value":"Atlas"}]`},
			{`{"description":""}`, "", `[{"name":"Material","value":"Cotton"},{"name":"Brand","value":"Atlas"}]`},
			{`{"characteristics":[]}`, "", "[]"},
		} {
			if step.body != "" {
				match = api("GET", item, "", 200)["version"].(string)
				api("PATCH", item, step.body, 200)
			}
			for _, out := range []map[string]any{api("GET", item, "", 200), call("GET", "/api/v1/shop/alpha/"+item, "", "", "", 200)} {
				list, _ := json.Marshal(out["characteristics"])
				if out["description"] != step.description || string(list) != step.characteristics {
					t.Fatalf("%s: %v %s", step.body, out["description"], list)
				}
			}
		}
		match = api("GET", item, "", 200)["version"].(string)
		for _, wrong := range []string{
			`{"description":"` + strings.Repeat("a", 5001) + `"}`,
			`{"characteristics":[{"name":" ","value":"x"}]}`,
			`{"characteristics":[{"name":"x","value":""}]}`,
			`{"characteristics":[{"name":"x","value":"` + strings.Repeat("a", 501) + `"}]}`,
			`{"characteristics":[` + strings.Repeat(`{"name":"x","value":"y"},`, 30) + `{"name":"x","value":"y"}]}`,
		} {
			api("PATCH", item, wrong, 422)
		}
		card := func() map[string]any {
			t.Helper()
			items := call("GET", "/api/v1/shop/alpha/products", "", "", "", 200)["items"].([]any)
			if len(items) != 1 {
				t.Fatal(items)
			}
			return items[0].(map[string]any)
		}
		if c := card(); c["id"] != id || c["price"] != nil || c["image_url"] != "" || c["status"] != nil || c["cost"] != nil {
			t.Fatal(c)
		}
		// Buyers see a category only when it, or a category inside it, has a published product.
		exec("INSERT INTO tezroq.media(organization_id,store_id,id,owner_id,expires_at,mime) VALUES ($1,$2,$3,$4,NULL,'image/png')", orgOne, alpha, cover, sellerA)
		top := api("POST", "categories", `{"name":"All","media_id":"`+cover+`"}`, 201)["id"].(string)
		empty := api("POST", "categories", `{"name":"Empty"}`, 201)["id"].(string)
		match = api("GET", "categories/"+cat, "", 200)["version"].(string)
		api("PATCH", "categories/"+cat, `{"parent_id":"`+top+`"}`, 200)
		shown := call("GET", "/api/v1/shop/alpha/categories", "", "", "", 200)["items"].([]any)
		if len(shown) != 2 {
			t.Fatal(shown)
		}
		first, second := shown[0].(map[string]any), shown[1].(map[string]any)
		if first["id"] != top || first["parent_id"] != nil || first["image_url"] != signed || first["media_id"] != nil || second["id"] != cat || second["parent_id"] != top || second["image_url"] != "" {
			t.Fatal(shown)
		}
		for category, want := range map[string]int{top: 1, cat: 1, empty: 0, "x": 0} {
			if got := call("GET", "/api/v1/shop/alpha/products?category_id="+category, "", "", "", 200)["items"].([]any); len(got) != want {
				t.Fatalf("%s: %v", category, got)
			}
		}
		if got := api("GET", "products?category_id="+top, "", 200)["items"].([]any); len(got) != 1 {
			t.Fatal(got)
		}
		call("GET", "/api/v1/shop/unknown-shop/categories", "", "", "", 404)
		match = api("GET", "categories/"+cat, "", 200)["version"].(string)
		api("PATCH", "categories/"+cat, `{"parent_id":""}`, 200)
		for _, extra := range []string{top, empty} {
			match = api("GET", "categories/"+extra, "", 200)["version"].(string)
			api("DELETE", "categories/"+extra, "", 200)
		}
		exec("DELETE FROM tezroq.media WHERE id=$1", cover)
		v := "variants/" + product["variants"].([]any)[0].(map[string]any)["id"].(string)
		setPrice := func(n string) {
			match = api("GET", v, "", 200)["version"].(string)
			api("PATCH", v, `{"price_minor":"`+n+`"}`, 200)
		}
		setPrice("200")
		lines := `"lines":[{"VariantID":"` + strings.TrimPrefix(v, "variants/") + `","unit":"pcs","quantity":"2"}]}`
		quote := api("POST", "prices/calculate", "{"+lines, 200)
		if quote["total"].(map[string]any)["amount_minor"] != "400" {
			t.Fatal(quote)
		}
		accept := `{"version":"` + quote["version"].(string) + `",` + lines
		api("POST", "prices/confirm", accept, 200)
		setPrice("300")
		if code(api("POST", "prices/confirm", accept, 409)) != "PRICE_CHANGED/" {
			t.Fatal("stale quote")
		}
		const photo = "40000000-0000-4000-8000-000000000001"
		exec("INSERT INTO tezroq.media(organization_id,store_id,id,owner_id,expires_at,mime) VALUES ($1,$2,$3,$4,NULL,'image/png')", orgOne, alpha, photo, sellerA)
		exec("INSERT INTO tezroq.product_media(organization_id,store_id,product_id,media_id) VALUES ($1,$2,$3,$4)", orgOne, alpha, id, photo)
		exec("INSERT INTO tezroq.variants(organization_id,store_id,product_id,sku,combination,price_minor) VALUES ($1,$2,$3,'shirt-xl',ARRAY['size','XL'],500)", orgOne, alpha, id)
		key := "signed/" + orgOne + "/" + alpha + "/" + photo
		c := card()
		if price := c["price"].(map[string]any); price["amount_minor"] != "300" || price["currency"] != "UZS" || c["price_varies"] != true || c["image_url"] != key+".png" {
			t.Fatal(c)
		}
		// The price zero is agreed later, so a buyer never sees it as a sum.
		exec("UPDATE tezroq.variants SET price_minor=0 WHERE sku='shirt-xl'")
		c = card()
		if price := c["price"].(map[string]any); price["amount_minor"] != "300" || c["price_varies"] != false {
			t.Fatal(c)
		}
		for _, shown := range []map[string]any{c, call("GET", "/api/v1/shop/alpha/"+item, "", "", "", 200)} {
			unpriced := 0
			for _, x := range shown["variants"].([]any) {
				switch x.(map[string]any)["price_minor"] {
				case nil:
					unpriced++
				case "0":
					t.Fatal(shown)
				}
			}
			if unpriced != 1 {
				t.Fatal(shown)
			}
		}
		exec("UPDATE tezroq.variants SET price_minor=500 WHERE sku='shirt-xl'")
		c = card()
		pub = call("GET", "/api/v1/shop/alpha/"+item, "", "", "", 200)
		if urls := pub["image_urls"].([]any); len(urls) != 1 || urls[0] != key || pub["currency"] != "UZS" {
			t.Fatal(pub)
		}
		// The list has all that the product page shows, and nothing private.
		for _, x := range pub["variants"].([]any) {
			delete(x.(map[string]any), "extras")
		}
		for _, field := range []string{"image_urls", "variants", "description", "characteristics"} {
			if c[field] == nil || !reflect.DeepEqual(c[field], pub[field]) {
				t.Fatalf("%s: list %v, detail %v", field, c[field], pub[field])
			}
		}
		// The seller detail has the edit data. The storefront response does not.
		detail := func() map[string]any {
			t.Helper()
			return api("GET", item, "", 200)
		}
		variant := func(sku string) map[string]any {
			t.Helper()
			for _, x := range detail()["variants"].([]any) {
				if x := x.(map[string]any); x["sku"] == sku {
					return x
				}
			}
			t.Fatalf("no variant %s", sku)
			return nil
		}
		link := detail()["product_images"].([]any)[0].(map[string]any)
		image := api("GET", "images/"+link["id"].(string), "", 200)
		if link["media_id"] != photo || link["version"] != image["version"] || detail()["images"].([]any)[0] != photo {
			t.Fatal(link, image)
		}
		if pub["product_images"] != nil {
			t.Fatal("private image links")
		}
		for _, x := range pub["variants"].([]any) {
			for _, field := range []string{"sku", "barcode", "version"} {
				if _, ok := x.(map[string]any)[field]; ok {
					t.Fatalf("storefront shows variant %s", field)
				}
			}
		}
		// A missing barcode stays and an empty barcode is removed.
		xl := "variants/" + variant("shirt-xl")["id"].(string)
		for _, step := range []struct {
			body string
			want any
		}{{`{"barcode":"478"}`, "478"}, {`{"price_minor":"600"}`, "478"}, {`{"barcode":""}`, nil}} {
			match = variant("shirt-xl")["version"].(string)
			api("PATCH", xl, step.body, 200)
			if got, ok := variant("shirt-xl")["barcode"]; !ok || got != step.want {
				t.Fatalf("%s: barcode %v", step.body, got)
			}
		}
		// A stale version wins over a taken SKU.
		stale := func(out map[string]any) {
			t.Helper()
			if e := out["error"].(map[string]any); e["code"] != "CONFLICT" || len(e["fields"].([]any)) != 0 {
				t.Fatal(out)
			}
		}
		match = variant("shirt-xl")["version"].(string)
		api("PATCH", xl, `{"price_minor":"500"}`, 200)
		stale(api("PATCH", xl, `{"sku":"shirt"}`, 409))
		taken := func(sku string, out map[string]any) {
			t.Helper()
			e := out["error"].(map[string]any)
			if fields := e["fields"].([]any); e["code"] != "SKU_TAKEN" || len(fields) != 1 || fields[0].(map[string]any)["path"] != "sku" || fields[0].(map[string]any)["value"] != sku {
				t.Fatal(out)
			}
		}
		taken("shirt", api("POST", "products", body, 409))
		taken("shirt-xl", api("POST", "products", `{"category":"`+cat+`","name":"Two","unit":"pcs","variants":[{"sku":"free","options":{"size":"S"}},{"sku":"shirt-xl","options":{"size":"M"}}]}`, 409))
		taken("shirt", api("POST", "variants", `{"product_id":"`+id+`","sku":"shirt","options":{"size":"S"}}`, 409))
		stale(api("POST", "variants", `{"product_id":"`+id+`","sku":"free","options":{"size":"XL"}}`, 409))
		match = variant("shirt-xl")["version"].(string)
		taken("shirt", api("PATCH", xl, `{"sku":"shirt"}`, 409))
		other := api("POST", "products", strings.Replace(body, `"sku":"shirt"`, `"sku":"copy-shirt"`, 1), 201)["id"].(string)
		match = detail()["version"].(string)
		taken("copy-shirt", api("POST", item+"/copy", `{"prefix":"copy-"}`, 409))
		match = api("GET", "products/"+other, "", 200)["version"].(string)
		if links := api("GET", "products/"+other, "", 200)["product_images"].([]any); len(links) != 0 {
			t.Fatal(links)
		}
		api("DELETE", "products/"+other, "", 200)
		exec("DELETE FROM tezroq.variants WHERE sku='shirt-xl' AND store_id=$1", alpha)
		exec("DELETE FROM tezroq.product_media WHERE media_id=$1", photo)
		exec("DELETE FROM tezroq.media WHERE id=$1", photo)
		exec("UPDATE tezroq.stores SET product_limit=1 WHERE id=$1", alpha)
		api("POST", "products", strings.Replace(body, "shirt", "new", 1), 422)
		exec("UPDATE tezroq.stores SET product_limit=NULL WHERE id=$1", alpha)
		switchTo(cookieA, orgOne, beta, 200)
		base = "/api/v1/stores/" + beta + "/"
		api("GET", item, "", 404)
		switchTo(cookieA, orgOne, alpha, 200)
		match = ""
	})

	if got["slug"] != "alpha" || got["time_zone"] != "Asia/Tashkent" || got["locale"] != "uz-Latn" || got["currency"] != "UZS" {
		t.Fatalf("defaults: %v", got)
	}
	path := "/api/v1/stores/" + alpha + "/settings"
	edit := func(body string, status int) map[string]any {
		return call("PATCH", path, cookieA, origin, body, status)
	}
	proposal := `{"schema_version":1,"expected_version":0,"layers":{"template":{"made_to_order":true,"preparation_duration":60},"variant":{"preparation_duration":120}}`
	preview := edit(proposal+`,"preview":true}`, 200)
	if preview["effective"].(map[string]any)["preparation_duration"] != float64(120) {
		t.Fatal(preview)
	}
	if call("GET", path, cookieA, noOrigin, "", 200)["version"] != float64(0) {
		t.Fatal("preview persisted")
	}
	if got := code(edit(`{"schema_version":1,"expected_version":0,"layers":{"store":{"reservation":true}}}`, 422)); got != "INVALID_CONFIG/resource_type" {
		t.Fatal(got)
	}
	edit(proposal+"}", 200)
	edit(proposal+"}", 409)
	edit(`{"schema_version":1,"expected_version":1,"restore_version":0}`, 200)
	edit(`{"schema_version":1,"expected_version":2,"restore_version":1}`, 200)
	dashboard := call("GET", "/api/v1/stores/"+alpha+"/dashboard", cookieA, noOrigin, "", 200)
	if dashboard["finance"] != true || dashboard["orders"] != true || dashboard["stock"] != true || dashboard["items"] == nil {
		t.Fatal("missing owner dashboard")
	}
	trend, ok := dashboard["trend"].([]any)
	if !ok || len(trend) != 30 {
		t.Fatal("expected thirty calendar days")
	}
	var date string
	if err := admin.QueryRow(ctx, "SELECT (now() AT TIME ZONE 'Asia/Tashkent')::date::text").Scan(&date); err != nil {
		t.Fatal(err)
	}
	for i, raw := range trend {
		row := raw.(map[string]any)
		if row["sales_minor"] != "0" || row["receipts_minor"] != "0" || row["orders"] != "0" {
			t.Fatal("unexpected activity in empty store", row)
		}
		if i == 0 && row["day"] != date {
			t.Fatal("wrong store business date", row)
		}
		if i > 0 && row["day"].(string) >= trend[i-1].(map[string]any)["day"].(string) {
			t.Fatal("calendar order is not descending")
		}
	}
	// A low stock row names the product, and the warehouse only when there are several.
	const lowID = "50000000-0000-4000-8000-00000000000"
	exec(`INSERT INTO tezroq.categories(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Low')`, orgOne, alpha, lowID+"1")
	exec(`INSERT INTO tezroq.products(organization_id,store_id,id,category_id,name,unit) VALUES ($1,$2,$3,$4,'Ko‘ylak','dona')`, orgOne, alpha, lowID+"2", lowID+"1")
	exec(`INSERT INTO tezroq.variants(organization_id,store_id,id,product_id,sku,combination) VALUES ($1,$2,$3,$4,'low-xl',ARRAY['size','XL','colour','Qora'])`, orgOne, alpha, lowID+"3", lowID+"2")
	exec(`INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Filial')`, orgOne, alpha, lowID+"4")
	lowRow := func() map[string]any {
		t.Helper()
		for _, x := range call("GET", "/api/v1/stores/"+alpha+"/dashboard", cookieA, noOrigin, "", 200)["items"].([]any) {
			if row := x.(map[string]any); row["ProductID"] == lowID+"2" {
				return row
			}
		}
		t.Fatal("missing low stock row")
		return nil
	}
	for i, want := range []string{"", "Filial › Ombor"} {
		exec(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,id,name) VALUES ($1,$2,$3,$4,$5)`, orgOne, alpha, lowID+"4", lowID+strconv.Itoa(5+i), []string{"Ombor", "Second"}[i])
		if i == 0 {
			exec(`INSERT INTO tezroq.stock_balances(organization_id,store_id,warehouse_id,variant_id,on_hand) VALUES ($1,$2,$3,$4,1)`, orgOne, alpha, lowID+"5", lowID+"3")
		}
		if row := lowRow(); row["Kind"] != "low" || row["Name"] != "Ko‘ylak · XL, Qora" || row["Unit"] != "dona" || row["OrderID"] != "" || row["Value"] != "1.000000" || row["Warehouse"] != want {
			t.Fatal(row)
		}
	}
	exec(`DELETE FROM tezroq.stock_balances WHERE variant_id=$1`, lowID+"3")
	exec(`DELETE FROM tezroq.warehouses WHERE branch_id=$1`, lowID+"4")
	exec(`DELETE FROM tezroq.branches WHERE id=$1`, lowID+"4")
	exec(`DELETE FROM tezroq.variants WHERE id=$1`, lowID+"3")
	exec(`DELETE FROM tezroq.products WHERE id=$1`, lowID+"2")
	exec(`DELETE FROM tezroq.categories WHERE id=$1`, lowID+"1")
	reportPath := "/api/v1/stores/" + alpha + "/reports/sales?day="
	if got := call("GET", reportPath+"2026-03-01", cookieA, noOrigin, "", 200); got["journal_warning"] != false || got["sales_minor"] != "0" {
		t.Fatal("empty daily report")
	}
	call("GET", reportPath+"2026-02-29", cookieA, noOrigin, "", 400)
	rangePath := "/api/v1/stores/" + alpha + "/reports/sales/range?from="
	if got := call("GET", rangePath+"2026-02-27&to=2026-03-01", cookieA, noOrigin, "", 200); len(got["days"].([]any)) != 3 || got["sales_minor"] != "0" || got["currency"] != "UZS" || got["journal_warning"] != false {
		t.Fatal(got)
	}
	for _, wrong := range []string{"2026-03-02&to=2026-03-01", "2026-01-01&to=2026-04-03", "2026-01-01"} {
		call("GET", rangePath+wrong, cookieA, noOrigin, "", 400)
	}
	call("GET", "/api/v1/stores/"+gamma+"/reports/sales/range?from=2026-03-01&to=2026-03-01", cookieA, noOrigin, "", 404)
	if before := dashboard["trend_before"].([]any); len(before) != 30 || before[0].(map[string]any)["day"].(string) >= trend[29].(map[string]any)["day"].(string) || before[29].(map[string]any)["sales_minor"] != "0" {
		t.Fatal(before)
	}
	call("GET", "/api/v1/stores/"+gamma+"/reports/sales?day=2026-03-01", cookieA, noOrigin, "", 404)
	call("GET", "/api/v1/stores/"+gamma+"/dashboard", cookieA, noOrigin, "", 404)
	call("POST", "/api/v1/stores/"+gamma+"/exports", cookieA, origin, "{}", 404)
	restored := call("GET", "/api/v1/stores/"+alpha+"/effective-config", cookieA, noOrigin, "", 200)
	if restored["version"] != float64(3) || restored["effective"].(map[string]any)["made_to_order"] != true {
		t.Fatal(restored)
	}
	if restored["capabilities"].(map[string]any)["staff.invite"] != true {
		t.Fatal(restored)
	}
	denyInvite := func() {
		menu := call("GET", path, cookieA, noOrigin, "", 200)
		if menu["capabilities"].(map[string]any)["staff.invite"] != false {
			t.Fatal(menu)
		}
		call("POST", "/api/v1/staff/invitations", cookieA, origin, `{"email":"new@example.org","role":"cashier"}`, 403)
	}
	exec("UPDATE tezroq.stores SET staff_invite_entitled=false WHERE id=$1", alpha)
	denyInvite()
	exec("UPDATE tezroq.stores SET staff_invite_entitled=true WHERE id=$1", alpha)
	// Only a finished upload of the seller can become the logo.
	const logoID, foreignID = "60000000-0000-4000-8000-000000000001", "60000000-0000-4000-8000-000000000002"
	exec("INSERT INTO tezroq.media(organization_id,store_id,id,owner_id,expires_at,mime) VALUES ($1,$2,$3,$4,NULL,'image/png'),($1,$2,$5,$6,NULL,'image/png')", orgOne, alpha, logoID, sellerA, foreignID, sellerB)
	look := func(media string) string {
		return `{"schema_version":1,"expected_version":3,"layers":{"store":{"staff_invite":false},"storefront":{"color":"#166a57","open":true,"logo_media":"` + media + `","description":"Bolalar kiyimi","layout":"list","comment":true}}}`
	}
	if got := code(edit(look(foreignID), 422)); got != "INVALID_CONFIG/logo_media" {
		t.Fatal(got)
	}
	if got := edit(look(logoID), 200)["logo_url"]; got != "signed/"+orgOne+"/"+alpha+"/"+logoID+".png" {
		t.Fatal(got)
	}
	exec("UPDATE tezroq.media SET owner_id=$2 WHERE id=$1", logoID, sellerB)
	// Another employee keeps the current logo when the other settings change.
	kept := edit(strings.Replace(look(logoID), `"expected_version":3`, `"expected_version":4`, 1), 200)
	if len(kept["layers"].(map[string]any)["storefront"].(map[string]any)) != 6 {
		t.Fatal("the closed response layer changed", kept)
	}
	if v := kept["storefront_options"].(map[string]any); v["logo_media"] != logoID || v["layout"] != "list" || v["comment"] != true || v["description"] != "Bolalar kiyimi" {
		t.Fatal(kept)
	}
	denyInvite()
	call("GET", "/api/v1/stores/"+gamma+"/settings", cookieA, noOrigin, "", 404)
	if got := strings.Join(names(cookieA), ","); got != "Alpha*,Beta" {
		t.Fatalf("active marker: %s", got)
	}

	// Slugs are unique across stores and tenants; settings are validated.
	for body, want := range map[string]string{
		`{"slug":"beta"}`:                                     "SLUG_TAKEN/slug",
		`{"slug":"gamma"}`:                                    "SLUG_TAKEN/slug",
		`{"slug":"Bad Slug"}`:                                 "INVALID_SETTING/slug",
		`{"slug":"a--b"}`:                                     "INVALID_SETTING/slug",
		`{"time_zone":"Mars/Base"}`:                           "INVALID_SETTING/time_zone",
		`{"locale":"en"}`:                                     "INVALID_SETTING/locale",
		`{"currency":"usd"}`:                                  "INVALID_SETTING/currency",
		`{"store_id":"` + gamma + `"}`:                        "INVALID_JSON/",
		`{"name":" "}`:                                        "INVALID_SETTING/name",
		`{"name":"a\u0000b"}`:                                 "INVALID_SETTING/name",
		`{"name":"` + strings.Repeat("o", 121) + `"}`:         "INVALID_SETTING/name",
		`{"name":"Wrong","expected_store_id":"` + beta + `"}`: "STORE_NOT_SELECTED/",
	} {
		status := map[string]int{"SLUG_TAKEN/slug": 409, "STORE_NOT_SELECTED/": 409, "INVALID_JSON/": 400}[want]
		if status == 0 {
			status = 422
		}
		if got := code(call("PATCH", "/api/v1/store", cookieA, origin, body, status)); got != want {
			t.Fatalf("%s: %s", body, got)
		}
	}
	call("PATCH", "/api/v1/store", cookieA, noOrigin, `{"locale":"ru"}`, 403)
	got = call("PATCH", "/api/v1/store", cookieA, origin, `{"slug":"alpha-shop","time_zone":"Europe/Moscow","locale":"ru","currency":"USD"}`, 200)
	if got["slug"] != "alpha-shop" || got["time_zone"] != "Europe/Moscow" || got["locale"] != "ru" || got["currency"] != "USD" || got["store_id"] != alpha {
		t.Fatalf("update: %v", got)
	}

	// A rename trims the name, keeps the other settings and reaches the audit log.
	long := strings.Repeat("ў", 120)
	for _, name := range []string{long, "Alpha"} {
		got = call("PATCH", "/api/v1/store", cookieA, origin, `{"name":"  `+name+` ","expected_store_id":"`+alpha+`"}`, 200)
		if got["name"] != name || got["slug"] != "alpha-shop" || got["currency"] != "USD" {
			t.Fatalf("rename: %v", got)
		}
	}
	var renamed int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM tezroq.audit_log WHERE store_id=$1 AND actor_id=$2
 AND resource='stores' AND diff->'name' IN (jsonb_build_object('before','Alpha','after',$3::text), jsonb_build_object('before',$3::text,'after','Alpha'))`,
		alpha, sellerA, long).Scan(&renamed); err != nil || renamed != 2 {
		t.Fatalf("rename audit: %d %v", renamed, err)
	}

	// After switching to Beta only Beta's data is visible; Alpha keeps its settings.
	got = switchTo(cookieA, orgOne, beta, 200)
	if got["store_id"] != beta || got["slug"] != "beta" || got["locale"] != "uz-Latn" {
		t.Fatalf("beta: %v", got)
	}
	got = call("GET", "/api/v1/store", cookieA, noOrigin, "", 200)
	if got["store_id"] != beta || got["time_zone"] != "Asia/Tashkent" {
		t.Fatalf("beta read: %v", got)
	}
	var alphaSlug string
	if err := admin.QueryRow(ctx, "SELECT slug FROM tezroq.stores WHERE id=$1", alpha).Scan(&alphaSlug); err != nil || alphaSlug != "alpha-shop" {
		t.Fatalf("alpha changed: %s %v", alphaSlug, err)
	}

	// The tenant context ends with the transaction on a reused pooled connection.
	conn, err := p.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	// Report from the callback by returning, so the transaction and the
	// connection are always released.
	err = pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
		if err := store.Scope(ctx, tx, sellerA, orgOne, alpha); err != nil {
			return err
		}
		var scoped, other int
		if err := tx.QueryRow(ctx, "SELECT count(*), count(*) FILTER (WHERE id<>$1) FROM tezroq.stores", alpha).Scan(&scoped, &other); err != nil {
			return err
		}
		if scoped != 1 || other != 0 {
			return fmt.Errorf("scope sees %d stores, %d foreign", scoped, other)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var settings string
	var n int
	err = conn.QueryRow(ctx, `SELECT current_setting('app.organization_id', true) || current_setting('app.store_id', true) ||
 current_setting('app.user_id', true), (SELECT count(*) FROM tezroq.stores)`).Scan(&settings, &n)
	if err != nil || settings != "" || n != 0 {
		t.Fatalf("tenant context leaked: %q %d %v", settings, n, err)
	}
	err = pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error { return store.Scope(ctx, tx, sellerB, orgOne, alpha) })
	if err != store.ErrNotMember {
		t.Fatalf("non-member scope: %v", err)
	}

	base := "/api/v1/stores/" + beta
	call("POST", base+"/exports?day=invalid", cookieA, origin, "", 400)
	job := call("POST", base+"/exports?day=2026-03-01", cookieA, origin, "", 202)
	exportPath := base + "/jobs/" + job["id"].(string)
	call("GET", exportPath+"/download", cookieA, noOrigin, "", 409)
	exec(`UPDATE tezroq.stores SET name='=SUM(1,2)"' WHERE id=$1`, beta)
	exec("SELECT tezroq.prepare_export()")
	if call("GET", exportPath, cookieA, noOrigin, "", 200)["status"] != "ready" {
		t.Fatal("export not ready")
	}
	req := httptest.NewRequest("GET", exportPath+"/download", nil)
	req.AddCookie(&http.Cookie{Name: "__Host-session", Value: cookieA})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	records, parseErr := csv.NewReader(rec.Body).ReadAll()
	if parseErr != nil || len(records) != 2 || len(records[1]) != 7 || records[1][0] != `'=SUM(1,2)"` || records[1][3] != "0" {
		t.Fatal("unsafe or incorrect export")
	}
	exec("UPDATE tezroq.stores SET name='Beta' WHERE id=$1", beta)

	// Removing the membership closes the active store immediately. Beta
	// gets a second owner first: a store never loses its last owner.
	exec("INSERT INTO tezroq.memberships VALUES ($1, $2, $3, 'owner')", orgOne, beta, sellerB)
	exec("DELETE FROM tezroq.memberships WHERE store_id=$1 AND user_id=$2", beta, sellerA)
	call("GET", exportPath+"/download", cookieA, noOrigin, "", 409)
	if got := code(call("GET", "/api/v1/store", cookieA, noOrigin, "", 409)); got != "STORE_NOT_SELECTED/" {
		t.Fatal(got)
	}
	if got := strings.Join(names(cookieA), ","); got != "Alpha" {
		t.Fatalf("after removal: %s", got)
	}

	// Creating an organization selects the new store for that session.
	var selected bool
	h := sha256.Sum256([]byte("fixture"))
	if err := admin.QueryRow(ctx, "SELECT store_id IS NOT NULL FROM tezroq.sessions WHERE digest=$1", h[:]).Scan(&selected); err != nil || !selected {
		t.Fatalf("new organization not selected: %v", err)
	}
}
