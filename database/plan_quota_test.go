package database

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

const importHeader = "group,name,unit,sku,barcode,price,stock,option1,value1,option2,value2"

const quotaRoot = "/api/v1/stores/" + planShopA + "/"

// goods adds n products without a variant directly to store A.
func (w *planWorld) goods(n int, category string) {
	w.t.Helper()
	w.exec(`INSERT INTO tezroq.products(organization_id,store_id,category_id,name,unit)
 SELECT $1,$2,$3,'Fixture '||i,'dona' FROM generate_series(1,$4::int) i`, planOrgA, planShopA, category, n)
}

func (w *planWorld) id(sql string, args ...any) string {
	w.t.Helper()
	var id string
	if err := w.super.QueryRow(w.t.Context(), sql, args...).Scan(&id); err != nil {
		w.t.Fatalf("%v\n%s", err, sql)
	}
	return id
}

func (w *planWorld) category(org, shop, name string) string {
	w.t.Helper()
	return w.id("INSERT INTO tezroq.categories(organization_id,store_id,name) VALUES($1,$2,$3) RETURNING id", org, shop, name)
}

// change sends an edit of the current version of a catalog record.
func (w *planWorld) change(status int, code, method, kind, id, user, body string) map[string]any {
	w.t.Helper()
	table := map[string]string{"images": "product_media"}[kind]
	if table == "" {
		table = kind
	}
	path := quotaRoot + kind + "/" + id
	if method == "POST" {
		path += "/copy"
	}
	version := w.id("SELECT xmin::text FROM tezroq."+table+" WHERE id=$1", id)
	return w.expect(status, code, method, path, user, body, "If-Match", version)
}

// file adds a finished upload of the owner of store A.
func (w *planWorld) file(bytes any, expiry string) string {
	w.t.Helper()
	return w.id(`INSERT INTO tezroq.media(organization_id,store_id,owner_id,mime,width,height,bytes,expires_at)
 VALUES($1,$2,$3,'image/png',1,1,$4,now()+$5::interval) RETURNING id`, planOrgA, planShopA, planOwnerA, bytes, expiry)
}

func (w *planWorld) used(metric string) (n int64) {
	w.t.Helper()
	err := pgx.BeginFunc(w.t.Context(), w.api, func(tx pgx.Tx) error {
		if err := tenant.Scope(w.t.Context(), tx, planOrgA, planShopA); err != nil {
			return err
		}
		return tx.QueryRow(w.t.Context(), "SELECT tezroq.plan_used($1,clock_timestamp())", metric).Scan(&n)
	})
	if err != nil {
		w.t.Fatal(err)
	}
	return n
}

// race runs the same number of requests at one time and counts the answers.
func (w *planWorld) race(n int, send func(i int) (int, map[string]any)) map[string]int {
	var wg sync.WaitGroup
	var mu sync.Mutex
	got := map[string]int{}
	for i := range n {
		wg.Go(func() {
			status, out := send(i)
			mu.Lock()
			defer mu.Unlock()
			got[fmt.Sprintf("%d %s", status, planCode(out))]++
		})
	}
	wg.Wait()
	return got
}

func quotaDetail(t *testing.T, out map[string]any, metric string, used, limit float64, action string) {
	t.Helper()
	d, _ := out["plan"].(map[string]any)
	if d["metric"] != metric || d["used"] != used || d["limit"] != limit || d["allowed_action"] != action {
		t.Fatalf("got %v", out)
	}
}

func TestPlanCatalogQuota(t *testing.T) {
	w := newPlanWorld(t)
	category := w.category(planOrgA, planShopA, "Main")
	n := 0
	product := func() string {
		n++
		return fmt.Sprintf(`{"category":%q,"name":"Product","unit":"dona","sku":"QUOTA-%d"}`, category, n)
	}

	t.Run("off and shadow permit", func(t *testing.T) {
		w.goods(50, category)
		w.expect(201, "", "POST", quotaRoot+"products", "owner-a", product())
		w.mode("products", "shadow")
		w.expect(201, "", "POST", quotaRoot+"products", "owner-a", product())
		w.count(1, "SELECT shadow_refused::int FROM tezroq.plan_usage WHERE store_id=$1 AND metric='products'", planShopA)
		w.exec("DELETE FROM tezroq.variants")
		w.exec("DELETE FROM tezroq.products")
	})
	w.mode("products", "enforce")

	t.Run("race for the last product", func(t *testing.T) {
		w.goods(49, category)
		bodies := make([]string, 8)
		for i := range bodies {
			bodies[i] = product()
		}
		got := w.race(len(bodies), func(i int) (int, map[string]any) {
			return w.call("POST", quotaRoot+"products", "owner-a", bodies[i])
		})
		if got["201 "] != 1 || got["409 LIMIT_REACHED"] != 7 {
			t.Fatal(got)
		}
		w.count(50, "SELECT count(*) FROM tezroq.products WHERE store_id=$1", planShopA)
		// The refused requests left neither a variant nor a charge of the old quota.
		w.count(1, "SELECT count(*) FROM tezroq.variants WHERE store_id=$1", planShopA)
		quotaDetail(t, w.expect(409, "LIMIT_REACHED", "POST", quotaRoot+"products", "owner-a", product()), "products", 50, 50, "archive_product")
	})

	t.Run("archive gives the place", func(t *testing.T) {
		one := w.id("SELECT id FROM tezroq.products WHERE store_id=$1 AND name='Product'", planShopA)
		w.change(409, "LIMIT_REACHED", "POST", "products", one, "owner-a", `{"prefix":"COPY-"}`)
		w.change(200, "", "PATCH", "products", one, "owner-a", `{"status":"archived"}`)
		if used := w.used("products"); used != 49 {
			t.Fatal(used)
		}
		w.change(201, "", "POST", "products", one, "owner-a", `{"prefix":"COPY-"}`)
		// An archived product cannot return, so it cannot take a place without a check.
		w.change(404, "NOT_FOUND", "PATCH", "products", one, "owner-a", `{"status":"published"}`)
		w.expect(409, "LIMIT_REACHED", "POST", quotaRoot+"products", "owner-a", product())
	})

	t.Run("other store", func(t *testing.T) {
		other := w.category(planOrgB, planShopB, "Other")
		w.expect(201, "", "POST", "/api/v1/stores/"+planShopB+"/products", "owner-b", fmt.Sprintf(`{"category":%q,"name":"B","unit":"dona","sku":"B-1"}`, other))
		w.expect(404, "NOT_FOUND", "POST", "/api/v1/stores/"+planShopB+"/products", "owner-a", product())
	})

	t.Run("existing products stay editable over the limit", func(t *testing.T) {
		w.goods(10, category)
		one := w.id("SELECT id FROM tezroq.products WHERE store_id=$1 AND status='draft' LIMIT 1", planShopA)
		w.change(200, "", "PATCH", "products", one, "owner-a", `{"name":"Renamed"}`)
		if status, _ := w.call("GET", quotaRoot+"products", "owner-a", ""); status != 200 {
			t.Fatal(status)
		}
	})

	t.Run("the old quota still counts", func(t *testing.T) {
		w.mode("products", "off")
		w.exec("UPDATE tezroq.stores SET product_limit=1 WHERE id=$1", planShopA)
		w.expect(422, "PRODUCT_LIMIT", "POST", quotaRoot+"products", "owner-a", product())
		w.exec("UPDATE tezroq.stores SET product_limit=NULL WHERE id=$1", planShopA)
	})

	t.Run("variants", func(t *testing.T) {
		w.exec("DELETE FROM tezroq.variants")
		w.exec("DELETE FROM tezroq.products")
		// A simple product has one hidden variant.
		id, _ := w.expect(201, "", "POST", quotaRoot+"products", "owner-a", product())["id"].(string)
		if used := w.used("skus"); used != 1 {
			t.Fatal(used)
		}
		w.override("skus", 3)
		w.mode("skus", "enforce")
		add := func(i int) (int, map[string]any) {
			return w.call("POST", quotaRoot+"variants", "owner-a", fmt.Sprintf(`{"product_id":%q,"sku":"RACE-%d","options":{"Size":"%d"}}`, id, i, i))
		}
		if got := w.race(6, add); got["201 "] != 2 || got["409 LIMIT_REACHED"] != 4 {
			t.Fatal(got)
		}
		one := w.id("SELECT id FROM tezroq.variants WHERE sku LIKE 'RACE-%' ORDER BY id LIMIT 1")
		// A variant that is active already takes no new place.
		w.change(200, "", "PATCH", "variants", one, "owner-a", `{"active":true}`)
		w.change(200, "", "PATCH", "variants", one, "owner-a", `{"active":false}`)
		if status, out := add(20); status != 201 {
			t.Fatal(status, out)
		}
		quotaDetail(t, w.change(409, "LIMIT_REACHED", "PATCH", "variants", one, "owner-a", `{"active":true}`), "skus", 3, 3, "deactivate_variant")
		// A product with more variants than places is not created at all.
		w.expect(409, "LIMIT_REACHED", "POST", quotaRoot+"products", "owner-a", fmt.Sprintf(`{"category":%q,"name":"Big","unit":"dona","variants":[{"sku":"BIG-1"}]}`, category))
		w.count(0, "SELECT count(*) FROM tezroq.products WHERE name='Big'")
		w.change(200, "", "PATCH", "products", id, "owner-a", `{"status":"archived"}`)
		if used := w.used("skus"); used != 0 {
			t.Fatal(used)
		}
	})

	t.Run("categories", func(t *testing.T) {
		w.override("categories", 2)
		w.mode("categories", "enforce")
		w.expect(201, "", "POST", quotaRoot+"categories", "owner-a", `{"name":"Second"}`)
		quotaDetail(t, w.expect(409, "LIMIT_REACHED", "POST", quotaRoot+"categories", "owner-a", `{"name":"Third"}`), "categories", 2, 2, "delete_category")
	})

	t.Run("images of one product", func(t *testing.T) {
		w.override("product_images", 2)
		w.mode("product_images", "enforce")
		files := []string{w.file(10, "1 hour"), w.file(10, "1 hour"), w.file(10, "1 hour")}
		body := func(images ...string) string {
			n++
			list, _ := json.Marshal(images)
			return fmt.Sprintf(`{"category":%q,"name":"Gallery","unit":"dona","sku":"IMAGE-%d","images":%s}`, category, n, list)
		}
		quotaDetail(t, w.expect(409, "LIMIT_REACHED", "POST", quotaRoot+"products", "owner-a", body(files...)), "product_images", 0, 2, "delete_image")
		w.mode("skus", "off")
		id, _ := w.expect(201, "", "POST", quotaRoot+"products", "owner-a", body(files[0]))["id"].(string)
		add := func(file string) (int, map[string]any) {
			return w.call("POST", quotaRoot+"images", "owner-a", fmt.Sprintf(`{"product_id":%q,"media_id":%q}`, id, file))
		}
		if got := w.race(2, func(i int) (int, map[string]any) { return add(files[i+1]) }); got["201 "] != 1 || got["409 LIMIT_REACHED"] != 1 {
			t.Fatal(got)
		}
		// Another product has its own places.
		w.expect(201, "", "POST", quotaRoot+"products", "owner-a", body(files[0]))
		w.change(200, "", "DELETE", "images", w.id("SELECT id FROM tezroq.product_media WHERE product_id=$1 LIMIT 1", id), "owner-a", "")
		if status, out := add(w.file(10, "1 hour")); status != 201 {
			t.Fatal(status, out)
		}
	})
}

func TestPlanStaffQuota(t *testing.T) {
	const invitations = "/api/v1/staff/invitations"
	w := newPlanWorld(t)
	w.paid("start", "-1 day", "1 day", true)
	w.mode("staff", "enforce")
	invite := func(email string) (int, map[string]any) {
		return w.call("POST", invitations, "owner-a", fmt.Sprintf(`{"email":%q,"role":"courier"}`, email))
	}
	// The employee of the fixture has one of the two places.
	got := w.race(5, func(i int) (int, map[string]any) { return invite(fmt.Sprintf("race-%d@example.org", i)) })
	if got["200 "] != 1 || got["409 LIMIT_REACHED"] != 4 {
		t.Fatal(got)
	}
	// An expired invitation gives its place back without a job.
	w.exec("UPDATE tezroq.invitations SET expires_at=now()-interval '1 second'")
	if used := w.used("staff"); used != 1 {
		t.Fatal(used)
	}
	if status, out := invite("new@example.org"); status != 200 {
		t.Fatal(status, out)
	}
	sum := sha256.Sum256([]byte("new"))
	w.exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES($1,'email','new@example.org')", sum[:])
	accept := fmt.Sprintf(`{"token":%q}`, w.invited["new@example.org"])

	// The plan has fewer places now. The invited person sees no detail of it.
	w.paid("", "", "", true)
	out := w.expect(409, "STAFF_LIMIT", "POST", "/api/v1/invitations/accept", "new", accept)
	if out["plan"] != nil {
		t.Fatal(out)
	}
	w.count(2, "SELECT count(*) FROM tezroq.memberships WHERE store_id=$1", planShopA)
	w.paid("start", "-1 day", "1 day", true)
	w.expect(200, "", "POST", "/api/v1/invitations/accept", "new", accept)
	w.expect(404, "INVITATION_NOT_FOUND", "POST", "/api/v1/invitations/accept", "new", accept)

	block := func(status int, code string, blocked bool) {
		t.Helper()
		w.expect(status, code, "PATCH", "/api/v1/staff/"+planStaffA, "owner-a", fmt.Sprintf(`{"blocked":%t}`, blocked))
	}
	block(200, "", true)
	if status, out := invite("late@example.org"); status != 200 {
		t.Fatal(status, out)
	}
	block(409, "LIMIT_REACHED", false)
	// Employees above the limit keep their work. Only a new place is refused.
	w.paid("", "", "", true)
	w.exec("UPDATE tezroq.memberships SET blocked_at=NULL WHERE user_id=$1", planStaffA)
	if status, _ := w.call("GET", quotaRoot+"products", "staff-a", ""); status != 200 {
		t.Fatal(status)
	}
}

func (w *planWorld) upload(id, user, mime string, body io.Reader) (int, map[string]any) {
	req := httptest.NewRequest("POST", quotaRoot+"media/"+id+"/complete", body)
	req.Header.Set("Origin", origin)
	req.Header.Set("Content-Type", mime)
	req.AddCookie(&http.Cookie{Name: "__Host-session", Value: user})
	rec := httptest.NewRecorder()
	w.router.ServeHTTP(rec, req)
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestPlanStorageQuota(t *testing.T) {
	w := newPlanWorld(t)
	picture := receiptImage(1)
	size := int64(len(picture))
	reserve := func() string {
		t.Helper()
		id, _ := w.expect(201, "", "POST", quotaRoot+"media/uploads", "owner-a", "")["id"].(string)
		return id
	}
	send := func(id string) (int, map[string]any) {
		return w.upload(id, "owner-a", "image/png", strings.NewReader(picture))
	}
	expectUsed := func(want int64) {
		t.Helper()
		if used := w.used("storage_bytes"); used != want {
			t.Fatalf("used %d, want %d", used, want)
		}
	}
	w.override("storage_bytes", int(2*size))
	w.mode("storage_bytes", "enforce")

	id := reserve()
	expectUsed(0)
	// A file that is not an image takes no place, and the client can try again.
	if status, out := w.upload(id, "owner-a", "image/png", strings.NewReader("fake")); status != 422 {
		t.Fatal(status, out)
	}
	if status, _ := w.upload(id, "owner-a", "image/jpeg", strings.NewReader(picture)); status != 422 {
		t.Fatal(status)
	}
	if status, _ := w.upload(id, "owner-b", "image/png", strings.NewReader(picture)); status != 404 {
		t.Fatal(status)
	}
	expectUsed(0)
	if status, out := send(id); status != 200 {
		t.Fatal(status, out)
	}
	w.count(1, "SELECT count(*) FROM tezroq.media WHERE id=$1 AND bytes=$2 AND purpose='catalog'", id, size)
	expectUsed(size)

	// A failure of the storage gives the place back.
	second := reserve()
	w.media.fail = true
	if status, _ := send(second); status != 503 {
		t.Fatal(status)
	}
	w.media.fail = false
	expectUsed(size)

	ids := []string{second, reserve(), reserve()}
	stored := w.media.count()
	got := w.race(2, func(i int) (int, map[string]any) { return send(ids[i]) })
	if got["200 "] != 1 || got["409 LIMIT_REACHED"] != 1 {
		t.Fatal(got)
	}
	// The refused file did not reach the storage.
	if now := w.media.count(); now > stored+2 {
		t.Fatal(now, stored)
	}
	expectUsed(2 * size)
	if status, out := send(ids[2]); status != 409 || planCode(out) != "LIMIT_REACHED" {
		t.Fatal(status, out)
	} else {
		quotaDetail(t, out, "storage_bytes", float64(2*size), float64(2*size), "delete_image")
	}

	// A crashed upload holds its place only until the end of its lease.
	w.exec("DELETE FROM tezroq.media")
	crashed := w.id(`INSERT INTO tezroq.media(organization_id,store_id,owner_id,bytes,uploading_until) VALUES($1,$2,$3,5,now()+interval '1 minute') RETURNING id`, planOrgA, planShopA, planOwnerA)
	expectUsed(5)
	w.exec("UPDATE tezroq.media SET uploading_until=now()-interval '1 second' WHERE id=$1", crashed)
	expectUsed(0)

	// A file with an unknown size and a receipt of a buyer take no place.
	w.file(nil, "1 hour")
	w.exec("UPDATE tezroq.media SET purpose='receipt' WHERE id=$1", w.file(7, "1 hour"))
	expectUsed(0)
	// A store of another tenant does not count.
	w.exec("INSERT INTO tezroq.media(organization_id,store_id,owner_id,mime,bytes) VALUES($1,$2,$3,'image/png',9)", planOrgB, planShopB, planOwnerB)
	expectUsed(0)
}

func TestPlanUnusedMedia(t *testing.T) {
	w := newPlanWorld(t)
	category := w.category(planOrgA, planShopA, "Main")
	w.goods(2, category)
	products := strings.Split(w.id("SELECT string_agg(id::text,',' ORDER BY id) FROM tezroq.products"), ",")
	attach := func(file, product string) string {
		t.Helper()
		id, _ := w.expect(201, "", "POST", quotaRoot+"images", "owner-a", fmt.Sprintf(`{"product_id":%q,"media_id":%q}`, product, file))["id"].(string)
		return id
	}
	temporary := func(file string, want bool) {
		t.Helper()
		n := 0
		if want {
			n = 1
		}
		w.count(n, "SELECT count(*) FROM tezroq.media WHERE id=$1 AND expires_at<=now()+interval '1 hour' AND expires_at>now()+interval '50 minutes'", file)
		w.count(1-n, "SELECT count(*) FROM tezroq.media WHERE id=$1 AND expires_at IS NULL", file)
	}
	file := w.file(10, "1 hour")
	first, second := attach(file, products[0]), attach(file, products[1])
	// One file counts once for two products.
	if used := w.used("storage_bytes"); used != 10 {
		t.Fatal(used)
	}
	w.change(200, "", "DELETE", "images", first, "owner-a", "")
	temporary(file, false)
	w.change(200, "", "DELETE", "images", second, "owner-a", "")
	temporary(file, true)
	// The owner can use the file again before it expires.
	again := attach(file, products[0])
	temporary(file, false)
	other := w.file(10, "1 hour")
	w.change(200, "", "PATCH", "images", again, "owner-a", fmt.Sprintf(`{"media_id":%q}`, other))
	temporary(file, true)
	temporary(other, false)

	// Each other use of a file keeps it.
	uses := map[string]string{
		"category": "UPDATE tezroq.categories SET media_id=$1 WHERE id='" + category + "'",
		"logo": `INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id)
 VALUES('` + planOrgA + `','` + planShopA + `',900,1,jsonb_build_object('storefront',jsonb_build_object('logo_media',$1::uuid::text)),'` + planOwnerA + `')`,
	}
	for name, sql := range uses {
		t.Run(name, func(t *testing.T) {
			file := w.file(10, "1 hour")
			link := attach(file, products[1])
			w.exec(sql, file)
			w.change(200, "", "DELETE", "images", link, "owner-a", "")
			temporary(file, false)
		})
	}
	// An older file has no size. The change of the plan must not delete it.
	old := w.file(nil, "1 hour")
	w.change(200, "", "DELETE", "images", attach(old, products[1]), "owner-a", "")
	temporary(old, false)
}

func TestPlanImportQuota(t *testing.T) {
	w := newPlanWorld(t)
	category := w.category(planOrgA, planShopA, "Main")
	for _, metric := range []string{"import_job_rows", "import_rows", "products", "skus"} {
		w.mode(metric, "enforce")
	}
	send := func(action, mode, token, body string) (int, map[string]any) {
		q := url.Values{"mode": {mode}, "format": {"csv"}, "category": {category}, "token": {token}}
		return w.call("POST", quotaRoot+"catalog-import/"+action+"?"+q.Encode(), "owner-a", body)
	}
	rows := func(prefix string, n int) string {
		var b strings.Builder
		b.WriteString(importHeader)
		for i := range n {
			fmt.Fprintf(&b, "\n%s,Imported,dona,%s-%d,,1000,,Size,%d,,", prefix, prefix, i, i)
		}
		return b.String()
	}
	preview := func(mode, body string) (string, map[string]any) {
		t.Helper()
		status, out := send("preview", mode, "", body)
		token, _ := out["token"].(string)
		if status != 200 || token == "" {
			t.Fatal(status, out)
		}
		return token, out
	}
	added := func(want int) {
		t.Helper()
		w.count(want, "SELECT coalesce(sum(delta),0)::int FROM tezroq.plan_usage_events WHERE store_id=$1 AND metric='import_rows'", planShopA)
		if used := w.used("import_rows"); used != int64(want) {
			t.Fatal(used)
		}
	}

	// Free has 20 rows for one file. The preview still works and names the limit.
	big := rows("big", 21)
	token, out := preview("create", big)
	quotaDetail(t, out, "import_job_rows", 0, 20, "split_import")
	w.expectAnswer(409, "LIMIT_REACHED")(send("commit", "create", token, big))
	added(0)
	body := rows("one", 3)

	w.paid("start", "-1 day", "1 day", true)
	w.override("import_rows", 5)
	for range 3 {
		if token, out = preview("create", body); out["plan"] != nil {
			t.Fatal(out)
		}
	}
	added(0)
	got := w.race(2, func(int) (int, map[string]any) { return send("commit", "create", token, body) })
	if got["200 "] != 1 {
		t.Fatal(got)
	}
	w.count(3, "SELECT count(*) FROM tezroq.variants WHERE sku LIKE 'one-%'")
	added(3)
	// The same file again changes nothing.
	if status, out := send("commit", "create", token, body); status != 409 {
		t.Fatal(status, out)
	}
	added(3)

	more := rows("two", 3)
	token, out = preview("create", more)
	quotaDetail(t, out, "import_rows", 3, 5, "request_plan")
	w.expectAnswer(409, "LIMIT_REACHED")(send("commit", "create", token, more))
	w.count(0, "SELECT count(*) FROM tezroq.variants WHERE sku LIKE 'two-%'")
	added(3)

	// A failure after the first product removes the products and the count.
	w.mode("import_rows", "off")
	w.exec("UPDATE tezroq.stores SET product_limit=2 WHERE id=$1", planShopA)
	two := rows("three", 1) + strings.TrimPrefix(rows("four", 1), importHeader)
	token, _ = preview("create", two)
	w.expectAnswer(422, "PRODUCT_LIMIT")(send("commit", "create", token, two))
	w.count(0, "SELECT count(*) FROM tezroq.variants WHERE sku LIKE 'three-%'")
	added(3)
	w.exec("UPDATE tezroq.stores SET product_limit=NULL WHERE id=$1", planShopA)

	// An update of prices is not a creation, also without a plan.
	w.paid("", "", "", true)
	update := "sku,price,stock\none-0,2000,"
	token, out = preview("update", update)
	if out["plan"] != nil {
		t.Fatal(out)
	}
	w.expectAnswer(200, "")(send("commit", "update", token, update))
	w.count(200000, "SELECT price_minor::int FROM tezroq.variants WHERE sku='one-0'")
	added(3)
}

func (w *planWorld) expectAnswer(status int, code string) func(int, map[string]any) {
	return func(got int, out map[string]any) {
		w.t.Helper()
		if got != status || planCode(out) != code {
			w.t.Fatalf("got %d %v, want %d %s", got, out, status, code)
		}
	}
}

func TestPlanQuotaRollback(t *testing.T) {
	w := newPlanWorld(t)
	w.mode("products", "enforce")
	category := w.category(planOrgA, planShopA, "Main")
	w.goods(49, category)
	check := plan.Check{Action: plan.AddProduct, Member: planOwner}
	// A transaction that rolls back gives its place to the next one.
	tx, err := w.api.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if err := tenant.Scope(t.Context(), tx, planOrgA, planShopA); err != nil {
		t.Fatal(err)
	}
	if err := plan.Authorize(t.Context(), tx, planOrgA, planShopA, check); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(t.Context(), "INSERT INTO tezroq.products(organization_id,store_id,category_id,name,unit) VALUES($1,$2,$3,'Lost','dona')", planOrgA, planShopA, category); err != nil {
		t.Fatal(err)
	}
	next := make(chan error, 1)
	go func() { next <- w.authorize(check) }()
	select {
	case err := <-next:
		t.Fatal("the second transaction did not wait", err)
	case <-time.After(200 * time.Millisecond):
	}
	if err := tx.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := <-next; err != nil {
		t.Fatal(err)
	}
	w.goods(1, category)
	var full *plan.Refusal
	if err := w.authorize(check); !errors.As(err, &full) {
		t.Fatal(err)
	}
}
