package database

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"

	"github.com/jackc/pgx/v5"
)

func checkCatalogImport(t *testing.T, admin *pgx.Conn, call func(method, path, user, body string) (int, map[string]any)) {
	ctx := t.Context()
	// Exercise import rollback against an explicitly controlled quota in
	// this isolated disposable database.
	var productLimit, monthlyLimit *int64
	if err := admin.QueryRow(ctx, "SELECT product_limit, monthly_product_limit FROM tezroq.stores WHERE id=$1", seedChil).Scan(&productLimit, &monthlyLimit); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, err := admin.Exec(ctx, "UPDATE tezroq.stores SET product_limit=$2,monthly_product_limit=$3 WHERE id=$1", seedChil, productLimit, monthlyLimit); err != nil {
			t.Error(err)
		}
	}()
	var used int64
	if err := admin.QueryRow(ctx, "SELECT coalesce(sum(products),0) FROM tezroq.quota_usage WHERE store_id=$1", seedChil).Scan(&used); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, "UPDATE tezroq.stores SET product_limit=$2, monthly_product_limit=NULL WHERE id=$1", seedChil, used+1); err != nil {
		t.Fatal(err)
	}
	var category string
	if err := admin.QueryRow(ctx, "INSERT INTO tezroq.categories(organization_id,store_id,name) VALUES($1,$2,'Import fixture') RETURNING id", seedAtlas, seedChil).Scan(&category); err != nil {
		t.Fatal(err)
	}
	const warehouse = "e0000000-0000-4000-8000-000000000001"
	base := "/api/v1/stores/" + seedChil + "/catalog-import/"
	q := url.Values{"mode": {"create"}, "format": {"csv"}, "category": {category}, "warehouse": {warehouse}}
	body := "group,name,unit,sku,barcode,price,stock,option1,value1,option2,value2\nshirt,Imported,dona,IMPORT-1,,50000.25,3,Size,S,,\nshirt,Imported,dona,IMPORT-2,,55000,4,Size,M,,"
	callImport := func(action, user, data string) (int, map[string]any) {
		return call("POST", base+action+"?"+q.Encode(), user, data)
	}
	if code, _ := callImport("preview", "courier", body); code != 403 {
		t.Fatalf("courier preview %d", code)
	}
	status, out := callImport("preview", "multi", body)
	token, ok := out["token"].(string)
	if status != 200 || !ok || token == "" {
		t.Fatalf("preview %d %v", status, out)
	}
	check := func(want int) {
		t.Helper()
		var count int
		if err := admin.QueryRow(ctx, "SELECT count(*) FROM tezroq.variants WHERE store_id=$1 AND sku LIKE 'IMPORT-%'", seedChil).Scan(&count); err != nil || count != want {
			t.Fatalf("variants %d want %d: %v", count, want, err)
		}
	}
	check(0)
	// Two product groups exceed the allowance of one. The first insert and
	// quota charge must roll back with the second group's failure.
	twoGroups := strings.Replace(body, "\nshirt,Imported,dona,IMPORT-2", "\nsecond,Imported second,dona,IMPORT-2", 1)
	status, out = callImport("preview", "multi", twoGroups)
	limitToken, ok := out["token"].(string)
	if status != 200 || !ok {
		t.Fatalf("quota preview %d %v", status, out)
	}
	q.Set("token", limitToken)
	if status, out = callImport("commit", "multi", twoGroups); status != 422 {
		t.Fatalf("quota commit %d %v", status, out)
	}
	check(0)
	var after int64
	if err := admin.QueryRow(ctx, "SELECT coalesce(sum(products),0) FROM tezroq.quota_usage WHERE store_id=$1", seedChil).Scan(&after); err != nil || after != used {
		t.Fatalf("quota rollback %d want %d %v", after, used, err)
	}
	// One grouped product with two variants now fits precisely.
	q.Set("token", token)
	if status, _ := callImport("commit", "multi", body+"\n"); status != 409 {
		t.Fatalf("modified preview %d", status)
	}
	check(0)
	if status, out := callImport("commit", "multi", body); status != 200 {
		t.Fatalf("create %d %v", status, out)
	}
	check(2)
	if status, _ := callImport("commit", "multi", body); status != 409 {
		t.Fatalf("repeat %d", status)
	}
	check(2)
	var products, stock, prices int
	if err := admin.QueryRow(ctx, `SELECT count(DISTINCT p.id),count(*) FILTER(WHERE sb.on_hand IN(3,4)),count(*) FILTER(WHERE v.price_minor IN(5000025,5500000))
 FROM tezroq.products p JOIN tezroq.variants v ON v.product_id=p.id JOIN tezroq.stock_balances sb ON sb.variant_id=v.id
 WHERE p.store_id=$1 AND p.status='draft' AND v.sku LIKE 'IMPORT-%'`, seedChil).Scan(&products, &stock, &prices); err != nil || products != 1 || stock != 2 || prices != 2 {
		t.Fatalf("create %d/%d/%d %v", products, stock, prices, err)
	}
	q.Set("mode", "update")
	q.Del("token")
	update := "sku,price,stock\nIMPORT-1,60000,5\nIMPORT-2,,7"
	status, out = callImport("preview", "multi", update)
	token, ok = out["token"].(string)
	if status != 200 || !ok {
		t.Fatalf("update preview %d %v", status, out)
	}
	q.Set("token", token)
	if _, err := admin.Exec(ctx, "UPDATE tezroq.variants SET price_minor=5100000 WHERE store_id=$1 AND sku='IMPORT-1'", seedChil); err != nil {
		t.Fatal(err)
	}
	if status, _ := callImport("commit", "multi", update); status != 409 {
		t.Fatalf("stale version %d", status)
	}
	q.Del("token")
	status, out = callImport("preview", "multi", update)
	token, ok = out["token"].(string)
	if status != 200 || !ok {
		t.Fatalf("fresh %d %v", status, out)
	}
	q.Set("token", token)
	if status, out := callImport("commit", "multi", update); status != 200 {
		t.Fatalf("update %d %v", status, out)
	}
	var actual string
	if err := admin.QueryRow(ctx, `SELECT string_agg(v.sku||':'||v.price_minor::text||':'||sb.on_hand::text,',' ORDER BY v.sku)
 FROM tezroq.variants v JOIN tezroq.stock_balances sb ON sb.variant_id=v.id WHERE v.store_id=$1 AND v.sku LIKE 'IMPORT-%'`, seedChil).Scan(&actual); err != nil || actual != "IMPORT-1:6000000:5.000000,IMPORT-2:5500000:7.000000" {
		t.Fatalf("update %s: %v", actual, err)
	}
	if status, _ := callImport("commit", "multi", update); status != 409 {
		t.Fatal(fmt.Sprintf("stale replay %d", status))
	}
	q.Del("token")
	// A count cannot invalidate an existing reservation.
	if _, err := admin.Exec(ctx, `UPDATE tezroq.stock_balances SET reserved=4 WHERE variant_id IN(SELECT id FROM tezroq.variants WHERE store_id=$1 AND sku='IMPORT-1')`, seedChil); err != nil {
		t.Fatal(err)
	}
	if status, out := callImport("preview", "multi", "sku,price,stock\nIMPORT-1,70000,3"); status != 200 || out["token"] != nil {
		t.Fatalf("reserved stock preview %d %v", status, out)
	}
	if _, err := admin.Exec(ctx, `UPDATE tezroq.stock_balances SET reserved=0 WHERE variant_id IN(SELECT id FROM tezroq.variants WHERE store_id=$1 AND sku='IMPORT-1')`, seedChil); err != nil {
		t.Fatal(err)
	}
	if status, _ := call("POST", "/api/v1/stores/"+seedYunus+"/catalog-import/preview?"+q.Encode(), "multi", update); status != 404 {
		t.Fatalf("foreign active shop %d", status)
	}

}

// Import creates persistent catalog, quota, stock and outbox records. Use its
// own disposable database, rather than contaminating the shared B17 suite.
func TestCatalogImport(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL for a disposable PostgreSQL cluster")
	}
	ctx := t.Context()
	cluster, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer cluster.Close(ctx)
	name := fmt.Sprintf("catalog_import_%d", time.Now().UnixNano())
	if _, err = cluster.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate"); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if _, err := cluster.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)"); err != nil {
			t.Error(err)
		}
	}()
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	u.User = url.User(Migrator)
	migrator, err := Open(ctx, u.String(), Migrator, "1", 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer migrator.Close()
	if err = Migrate(ctx, migrator); err != nil {
		t.Fatal(err)
	}
	u.User = url.User("postgres")
	admin, err := pgx.Connect(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	if _, err = admin.Exec(ctx, multistoreSeed); err != nil {
		t.Fatal(err)
	}
	for _, user := range []string{"multi", "courier"} {
		h := sha256.Sum256([]byte("import-" + user))
		if _, err = admin.Exec(ctx, "INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email',$2)", h[:], email(user)); err != nil {
			t.Fatal(err)
		}
	}
	u.User = url.User(API)
	runtime, err := Open(ctx, u.String(), API, "1", 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer runtime.Close()
	router := chi.NewRouter()
	handler := store.Handler{DB: runtime, Origin: origin}
	handler.Register(router)
	catalog.Register(router, handler)
	call := func(method, path, user, body string) (int, map[string]any) {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Origin", origin)
		contentType := "application/octet-stream"
		if path == "/api/v1/session/store" {
			contentType = "application/json"
		}
		req.Header.Set("Content-Type", contentType)
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "import-" + user})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		out := map[string]any{}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatalf("invalid JSON: %d %s", w.Code, w.Body)
		}
		return w.Code, out
	}
	for _, user := range []string{"multi", "courier"} {
		if status, out := call("POST", "/api/v1/session/store", user, fmt.Sprintf(`{"organization_id":%q,"store_id":%q}`, seedAtlas, seedChil)); status != 200 {
			t.Fatalf("%s switch %d: %v", user, status, out)
		}
	}
	checkCatalogImport(t, admin, call)
}
