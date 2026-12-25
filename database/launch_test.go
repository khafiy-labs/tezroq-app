package database

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httptest"
	urlpkg "net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/setup"
	"github.com/khafiy-labs/tezroq-app/internal/platform/onboarding"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/pressly/goose/v3"
)

// checkLaunch takes one store through the opening flow. The server finds the
// step in the data of the store, and the launch happens one time.
func checkLaunch(t *testing.T, p *pgxpool.Pool, url string) {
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
	for _, user := range []string{"owner", "manager", "seller"} {
		sum := sha256.Sum256([]byte("launch-" + user))
		exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES ($1,'email',$2)", sum[:], "launch-"+user+"@example.org")
	}
	stores := store.Handler{DB: p, Origin: platOrigin}
	router := chi.NewRouter()
	router.Use(middleware.RequestID)
	stores.Register(router)
	policy.Register(router, stores, true, true)
	setup.Register(router, stores, true)
	onboarding.Register(router, stores, "example.org", "admin.example.org", true)
	catalog.Register(router, stores)
	cart.Register(router, stores)
	inventory.Register(router, stores)
	router.Post("/api/v1/organizations", organization.Create(p, platOrigin))
	send := func(user, method, path, body, match string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/v1/"+path, strings.NewReader(body))
		req.Header.Set("Origin", platOrigin)
		if strings.HasSuffix(path, "inventory/movements") {
			req.Header.Set("Idempotency-Key", "launch-stock")
		}
		if match != "" {
			req.Header.Set("If-Match", match)
		}
		req.AddCookie(&http.Cookie{Name: "__Host-session", Value: "launch-" + user})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	call := func(user, method, path, body string, want int, contains ...string) string {
		t.Helper()
		w := send(user, method, path, body, "")
		if w.Code != want {
			t.Fatalf("%s %s as %s: got %d want %d: %s", method, path, user, w.Code, want, w.Body)
		}
		for _, part := range contains {
			if !strings.Contains(w.Body.String(), part) {
				t.Fatalf("%s %s as %s: missing %s in %s", method, path, user, part, w.Body)
			}
		}
		return w.Body.String()
	}
	patch := func(path, body string) {
		t.Helper()
		if w := send("owner", "PATCH", path, body, parseVersion(t, call("owner", "GET", path, "", 200))); w.Code != 200 {
			t.Fatalf("PATCH %s: %d %s", path, w.Code, w.Body)
		}
	}
	id := func(body, key string) string {
		t.Helper()
		var row map[string]any
		if err := json.Unmarshal([]byte(body), &row); err != nil {
			t.Fatal(err)
		}
		value, _ := row[key].(string)
		if value == "" {
			t.Fatalf("no %s in %s", key, body)
		}
		return value
	}
	shop := id(call("owner", "POST", "organizations", `{"name":"Launch Atlas","industry":"clothing"}`, 201), "store_id")
	seat := "stores/" + shop
	type flow struct {
		Version  int64   `json:"version"`
		Launched *string `json:"launched_at"`
		Step     *string `json:"step"`
		Answers  map[string]any
		Steps    []struct {
			Key     string   `json:"key"`
			Ready   bool     `json:"ready"`
			Issues  []string `json:"issues"`
			Product string   `json:"product_id"`
		} `json:"steps"`
	}
	look := func() (f flow) {
		t.Helper()
		if err := json.Unmarshal([]byte(call("owner", "GET", seat+"/setup", "", 200)), &f); err != nil || len(f.Steps) != 4 {
			t.Fatal("no steps", err)
		}
		return f
	}
	// at checks the current step and what it lacks. The steps before it are ready.
	at := func(step string, issues ...string) flow {
		t.Helper()
		f := look()
		if f.Step == nil || *f.Step != step || f.Launched != nil {
			t.Fatalf("want %s, got %+v", step, f)
		}
		for _, s := range f.Steps {
			if s.Key == step {
				if !slices.Equal(s.Issues, issues) || s.Ready != (len(issues) == 0) {
					t.Fatalf("%s lacks %v, want %v", step, s.Issues, issues)
				}
				return f
			}
			if !s.Ready {
				t.Fatalf("%s is not ready before %s", s.Key, step)
			}
		}
		t.Fatalf("no step %s", step)
		return f
	}
	launched := func(user string, want bool) {
		t.Helper()
		call(user, "GET", "stores", "", 200, fmt.Sprintf(`"launched":%t`, want))
	}

	at("store", "PREPARATION_REQUIRED", "PURCHASE_REQUIRED", "ADDRESS_REQUIRED")
	launched("owner", false)
	call("owner", "PUT", seat+"/setup", `{"expected_version":1,"answers":{"industry":"clothing","preparation":"ready","purchase":"self"}}`, 200, `"step":"store"`)
	at("store", "FINISH_REQUIRED", "ADDRESS_REQUIRED")
	call("owner", "POST", seat+"/setup/finish", `{"expected_version":2}`, 200)
	at("store", "ADDRESS_REQUIRED")
	call("owner", "POST", seat+"/onboarding", `{"action":"claim","slug":"launch-atlas"}`, 200)
	at("product", "PRODUCT_REQUIRED")

	category := id(call("owner", "POST", seat+"/categories", `{"name":"Futbolkalar"}`, 201), "id")
	product := id(call("owner", "POST", seat+"/products", `{"category":"`+category+`","name":"Futbolka","sku":"F","unit":"dona"}`, 201), "id")
	if f := at("product", "PRODUCT_NOT_ON_SALE"); f.Steps[1].Product != product {
		t.Fatalf("the flow continues with product %q", f.Steps[1].Product)
	}
	var row struct {
		Variants []struct {
			ID string `json:"id"`
		} `json:"variants"`
	}
	if err := json.Unmarshal([]byte(call("owner", "GET", seat+"/products/"+product, "", 200)), &row); err != nil || len(row.Variants) != 1 {
		t.Fatal("no variant", err)
	}
	patch(seat+"/variants/"+row.Variants[0].ID, `{"price_minor":"4500000"}`)
	patch(seat+"/products/"+product, `{"status":"published"}`)
	at("sales", "FULFILLMENT_REQUIRED")

	// The owner corrects the first step after the finish. The sales policy
	// follows, and a quote store also needs a way to receive and to pay.
	call("owner", "PUT", seat+"/setup", `{"expected_version":2,"answers":{"industry":"flowers"}}`, 422, "SETUP_INCOMPLETE", `"purchase"`)
	call("owner", "PUT", seat+"/setup", `{"expected_version":2,"answers":{"industry":"flowers","preparation":"both","purchase":"quote"}}`, 200, `"purchase":"quote"`)
	call("owner", "GET", seat+"/sales-policy/v2", "", 200, `"version":2`, `"draft":null`, `"path":"quote"`)
	at("sales", "FULFILLMENT_REQUIRED")
	call("owner", "PUT", seat+"/setup", `{"expected_version":2,"answers":{"industry":"flowers","preparation":"both","purchase":"quote"}}`, 200, `"version":3`)
	call("owner", "PUT", seat+"/setup", `{"expected_version":3,"answers":{"industry":"flowers","preparation":"both","purchase":"both"}}`, 200, `"purchase":"both"`)
	call("owner", "GET", seat+"/sales-policy/v2", "", 200, `"version":3`)

	// A change of the path in the panel becomes the answer.
	terms := `{"expected_version":%d,"terms":{"path":"direct","pickup":true,"payments":[{"method":"cash","timing":"receipt","fulfillments":["pickup"]}]}}`
	call("owner", "PUT", seat+"/sales-policy/v2/draft", fmt.Sprintf(terms, 3), 200)
	if f := at("sales", "PICKUP_POINT_REQUIRED"); f.Answers["purchase"] != "self" {
		t.Fatalf("the answer is %v", f.Answers["purchase"])
	}
	call("owner", "PATCH", seat+"/settings", `{"expected_version":1,"schema_version":1,"layers":{"storefront":{"color":"#b83a14","open":false,"require_name":true,"require_phone":true,"pickup_address":"Navoiy 1","pickup_hours":"09:00-18:00"}}}`, 200)
	at("sales", "TERMS_NOT_ACTIVE")
	call("owner", "POST", seat+"/sales-policy/v2/activate", `{"expected_version":4}`, 200)
	at("telegram", "BOT_REQUIRED")
	exec(`INSERT INTO tezroq.store_bots(organization_id,store_id,bot_id,username,token_cipher,menu_text) SELECT organization_id,id,9861,'launch_atlas_bot','x','Do‘kon' FROM tezroq.stores WHERE id=$1`, shop)
	at("telegram", "BOT_NOT_CONNECTED")
	exec(`UPDATE tezroq.store_bots SET synced_at=now(),sync_error='BOT_TOKEN_REVOKED' WHERE store_id=$1`, shop)
	at("telegram", "BOT_TOKEN_REVOKED")
	exec(`UPDATE tezroq.store_bots SET sync_error='', pending=ARRAY['menu'] WHERE store_id=$1`, shop)
	at("telegram", "BOT_NOT_CONNECTED")
	exec(`UPDATE tezroq.store_bots SET pending='{}' WHERE store_id=$1`, shop)
	at("telegram")

	// Two more members of the draft. Neither of them owns it.
	for user, role := range map[string]string{"manager": "admin", "seller": "seller"} {
		sum := sha256.Sum256([]byte("launch-" + user))
		exec(`INSERT INTO tezroq.users(email) VALUES ($1) ON CONFLICT DO NOTHING`, "launch-"+user+"@example.org")
		exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) SELECT s.organization_id,s.id,u.id,$3 FROM tezroq.stores s,tezroq.users u WHERE s.id=$1 AND u.email=$2`, shop, "launch-"+user+"@example.org", role)
		exec(`UPDATE tezroq.sessions SET (organization_id,store_id)=(SELECT organization_id,id FROM tezroq.stores WHERE id=$1) WHERE digest=$2`, shop, sum[:])
		launched(user, false)
	}
	call("seller", "GET", seat+"/setup", "", 403)
	call("manager", "POST", seat+"/sales-state", `{"expected_version":0,"state":"live"}`, 403)

	// The runtime cannot launch a store by hand.
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(ctx, "UPDATE tezroq.store_setups SET launched_at=now()"); err == nil || !strings.Contains(err.Error(), "permission denied") {
		t.Fatalf("the runtime changed the launch: %v", err)
	}
	_ = tx.Rollback(ctx)

	version := func() string {
		t.Helper()
		var v int
		if err := admin.QueryRow(ctx, "SELECT coalesce(max(version),0) FROM tezroq.sales_states WHERE store_id=$1", shop).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return fmt.Sprint(v)
	}
	call("owner", "POST", seat+"/sales-state", `{"expected_version":`+version()+`,"state":"inquiries_only"}`, 422, "STORE_NOT_READY")
	call("owner", "POST", seat+"/sales-state", `{"expected_version":`+version()+`,"state":"live"}`, 422, "STORE_NOT_READY", `"product"`)
	var warehouse string
	if err := admin.QueryRow(ctx, "SELECT id::text FROM tezroq.warehouses WHERE store_id=$1 AND is_default", shop).Scan(&warehouse); err != nil {
		t.Fatal(err)
	}
	call("owner", "POST", seat+"/inventory/movements", fmt.Sprintf(`{"kind":"receipt","warehouse_id":%q,"variant_id":%q,"quantity":"5"}`, warehouse, row.Variants[0].ID), 201)

	// A direct API call cannot bypass the setup or configured address.
	exec("UPDATE tezroq.store_onboarding SET address_at=NULL WHERE store_id=$1", shop)
	call("owner", "POST", seat+"/sales-state", `{"expected_version":`+version()+`,"state":"live"}`, 422, "STORE_NOT_READY", `"store_setup"`)
	exec("UPDATE tezroq.store_onboarding SET address_at=now() WHERE store_id=$1", shop)
	exec("UPDATE tezroq.store_setups SET completed_at=NULL WHERE store_id=$1", shop)
	call("owner", "POST", seat+"/sales-state", `{"expected_version":`+version()+`,"state":"live"}`, 422, "STORE_NOT_READY", `"store_setup"`)
	exec("UPDATE tezroq.store_setups SET completed_at=now() WHERE store_id=$1", shop)
	call("owner", "POST", seat+"/sales-state", `{"expected_version":`+version()+`,"state":"live"}`, 200, `"state":"live"`)
	var fake int
	if err := admin.QueryRow(ctx, "SELECT count(*) FROM tezroq.bot_test_orders WHERE store_id=$1", shop).Scan(&fake); err != nil || fake != 0 {
		t.Fatal("launch created fake trial", fake, err)
	}

	call("owner", "GET", seat+"/onboarding", "", 200, `"public_url":"https://launch-atlas.example.org"`)
	public := call("owner", "GET", "shop/launch-atlas", "", 200, `"industry":"flowers"`)
	if strings.Contains(public, `"answers"`) || strings.Contains(public, `"completed_at"`) {
		t.Fatal("private setup leaked", public)
	}

	first := look()
	if first.Launched == nil || first.Step != nil {
		t.Fatalf("after the launch: %+v", first)
	}
	for _, user := range []string{"owner", "manager", "seller"} {
		launched(user, true)
	}
	call("owner", "PUT", seat+"/setup", fmt.Sprintf(`{"expected_version":%d,"answers":{"industry":"other","preparation":"made","purchase":"self"}}`, first.Version), 409, "SETUP_COMPLETED")

	// A pause and a broken bot do not return the store to the flow.
	call("owner", "POST", seat+"/sales-state", `{"expected_version":`+version()+`,"state":"paused"}`, 200)
	if got := call("owner", "GET", seat+"/onboarding", "", 200); strings.Contains(got, "public_url") {
		t.Fatal("paused shop exposes public URL")
	}
	exec(`DELETE FROM tezroq.store_bots WHERE store_id=$1`, shop)
	if later := look(); later.Step != nil || later.Launched == nil || *later.Launched != *first.Launched {
		t.Fatalf("after the pause: %+v", later)
	}
	launched("owner", true)
	// A store that is older than the setup never had a draft.
	exec(`DELETE FROM tezroq.store_setups WHERE store_id=$1`, shop)
	launched("owner", true)
	exec(`DELETE FROM tezroq.outbox WHERE store_id=$1`, shop)
}

// The migration finds the stores that opened before it.
func TestStoreLaunchUpgrade(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("disposable PostgreSQL required")
	}
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	admin, err := pgx.Connect(ctx, url)
	must(err)
	defer admin.Close(ctx)
	name := fmt.Sprintf("launch_upgrade_%d", time.Now().UnixNano())
	must(execOK(admin.Exec(ctx, "CREATE DATABASE "+name+" OWNER tezroq_migrate")))
	defer func() { _, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)") }()
	u, err := urlpkg.Parse(url)
	must(err)
	u.Path = "/" + name
	data, err := pgx.Connect(ctx, u.String())
	must(err)
	defer data.Close(ctx)
	u.User = urlpkg.User(Migrator)
	pool, err := Open(ctx, u.String(), Migrator, "1", 2*time.Second)
	must(err)
	defer pool.Close()
	db := stdlib.OpenDBFromPool(pool)
	defer db.Close()
	files, err := fs.Sub(migrations, "migrations")
	must(err)
	provider, err := goose.NewProvider(goose.DialectPostgres, db, files)
	must(err)
	_, err = provider.UpTo(ctx, 112)
	must(err)
	const org, user = "10000000-0000-4000-8000-000000011301", "30000000-0000-4000-8000-000000011301"
	exec := func(sql string, args ...any) {
		t.Helper()
		must(execOK(data.Exec(ctx, sql, args...)))
	}
	exec("INSERT INTO tezroq.organizations(id,name) VALUES ($1,'launch')", org)
	exec("INSERT INTO tezroq.users(id,email) VALUES ($1,'launch-upgrade@example.org')", user)
	shops := map[string]string{}
	for i, slug := range []string{"never", "draft-state", "opened", "paused", "ordered", "older"} {
		id := fmt.Sprintf("20000000-0000-4000-8000-00000001130%d", i)
		shops[slug] = id
		exec("INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,$3,$3)", org, id, "launch-"+slug)
		if slug != "older" {
			exec("INSERT INTO tezroq.store_setups(organization_id,store_id,answers) VALUES ($1,$2,'{}')", org, id)
			exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id) VALUES ($1,$2,1,1,'{"storefront":{"open":false}}',$3)`, org, id, user)
		}
	}
	exec(`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id) VALUES ($1,$2,1,'draft',$3)`, org, shops["draft-state"], user)
	exec(`INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id,created_at) VALUES ($1,$2,2,1,'{"storefront":{"open":true}}',$3,'2026-05-01T00:00:00Z'),($1,$2,3,1,'{"storefront":{"open":false}}',$3,'2026-06-01T00:00:00Z')`, org, shops["opened"], user)
	exec(`INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id,created_at) VALUES ($1,$2,1,'live',$3,'2026-07-01T00:00:00Z'),($1,$2,2,'paused',$3,'2026-08-01T00:00:00Z')`, org, shops["paused"], user)
	// Only the row of the order matters here, not its reservation.
	exec("SET session_replication_role=replica")
	exec(`INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total) VALUES ($1,$2,$2,$3,'k','x',$2,'c','UZS',1)`, org, shops["ordered"], user)
	exec("SET session_replication_role=origin")

	verify := func(step string) {
		t.Helper()
		var got string
		must(data.QueryRow(ctx, `SELECT string_agg(s.slug||'='||CASE WHEN u.store_id IS NULL THEN 'none' WHEN u.launched_at IS NULL THEN 'null' WHEN u.launched_at>'2026-07-31' THEN 'set' ELSE to_char(u.launched_at AT TIME ZONE 'UTC','MM-DD') END,' ' ORDER BY s.slug)
 FROM tezroq.stores s LEFT JOIN tezroq.store_setups u ON u.store_id=s.id`).Scan(&got))
		if want := "launch-draft-state=null launch-never=null launch-older=none launch-opened=05-01 launch-ordered=set launch-paused=07-01"; got != want {
			t.Fatalf("%s: got %s", step, got)
		}
		var open string
		must(data.QueryRow(ctx, `SELECT coalesce(string_agg(relname,','),'') FROM pg_class WHERE oid=ANY(ARRAY['tezroq.store_setups','tezroq.sales_states','tezroq.settings_versions','tezroq.orders','tezroq.order_history']::regclass[]) AND NOT (relrowsecurity AND relforcerowsecurity)`).Scan(&open))
		if open != "" {
			t.Fatalf("%s: row security is not forced on %s", step, open)
		}
	}
	_, err = provider.Up(ctx)
	must(err)
	verify("up")
	_, err = provider.DownTo(ctx, 112)
	must(err)
	_, err = provider.Up(ctx)
	must(err)
	verify("second up")
}
