package database

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"maps"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/setup"
	"github.com/khafiy-labs/tezroq-app/internal/integrations/webhook"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

const (
	accountDraft = "/api/v1/setup/draft"
	openStore    = "/api/v1/organizations"
)

// draftWorld adds the routes of the opening flow to the seller API.
func draftWorld(t *testing.T) (*planWorld, *fakeTelegram) {
	t.Helper()
	w := newPlanWorld(t)
	stores := store.Handler{DB: w.api, Origin: origin}
	setup.Register(w.router, stores, true)
	inventory.Register(w.router, stores)
	w.router.Post(openStore, organization.Create(w.api, origin))
	const manager, child = "9870:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "9871:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	telegram := &fakeTelegram{manager: "9870", managedNames: map[string]string{"9870": "draft_manager_bot", "9871": "draft_shop_bot"},
		managedTokens: map[int64]string{9871: child}, secrets: map[string]string{}, fail: map[string]int{}}
	bots := &bot.Service{DB: w.api, Key: bot.NewKey(), Origin: origin, Shared: 9870, ManagedToken: manager, Transport: telegram}
	bot.Register(w.router, stores, bots)
	w.router.Post("/api/v1/webhooks/telegram/{bot_ref}", webhook.Telegram(w.api, "9870", "draft-secret", bots, nil))
	return w, telegram
}

// device signs an account in. Each device of the account has its own session.
func (w *planWorld) device(account, name string) {
	w.t.Helper()
	sum := sha256.Sum256([]byte(name))
	w.exec("INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES($1,'email',$2)", sum[:], account+"@example.org")
}

func draftBody(section string, version int, values string) string {
	return fmt.Sprintf(`{"section":%q,"expected_version":%d,"values":%s}`, section, version, values)
}

// typedIn returns the version and the values of one section.
func typedIn(t *testing.T, out map[string]any, section string) (int, map[string]any) {
	t.Helper()
	s, ok := out["sections"].(map[string]any)[section].(map[string]any)
	if !ok {
		t.Fatalf("no section %s in %v", section, out)
	}
	return int(s["version"].(float64)), s["values"].(map[string]any)
}

func wantTyped(t *testing.T, out map[string]any, section string, version int, values string) {
	t.Helper()
	want := map[string]any{}
	if err := json.Unmarshal([]byte(values), &want); err != nil {
		t.Fatal(err)
	}
	if v, got := typedIn(t, out, section); v != version || !reflect.DeepEqual(got, want) {
		t.Fatalf("%s: got version %d %v, want %d %s", section, v, got, version, values)
	}
}

// newShop opens a store from the draft of a new account and returns its path.
func (w *planWorld) newShop(account string) (shop, root string) {
	w.t.Helper()
	w.device(account, account)
	draft := w.expect(200, "", "PUT", accountDraft, account, draftBody("store", 0, `{"name":"Atlas","industry":"clothing"}`))
	out := w.expect(201, "", "POST", openStore, account, `{"name":"Atlas","industry":"clothing"}`, "Idempotency-Key", draft["key"].(string))
	shop = out["store_id"].(string)
	return shop, "/api/v1/stores/" + shop
}

func TestOpeningDraftAccount(t *testing.T) {
	w, _ := draftWorld(t)
	w.device("draft", "laptop")
	w.device("draft", "phone")
	w.device("stranger", "stranger")

	out := w.expect(200, "", "GET", accountDraft, "laptop", "")
	if out["key"] != nil || len(out["sections"].(map[string]any)) != 4 {
		t.Fatal(out)
	}
	for _, name := range []string{"store", "product", "sales", "telegram"} {
		wantTyped(t, out, name, 0, "{}")
	}
	w.expect(401, "UNAUTHORIZED", "GET", accountDraft, "nobody", "")
	w.expect(403, "INVALID_ORIGIN", "PUT", accountDraft, "laptop", draftBody("store", 0, "{}"), "Origin", "https://evil.example")
	w.count(0, "SELECT count(*) FROM tezroq.users WHERE email='draft@example.org'")

	const first = `{"name":"Atlas ","industry":"clothing"}`
	out = w.expect(200, "", "PUT", accountDraft, "laptop", draftBody("store", 0, first))
	key, _ := out["key"].(string)
	if key == "" {
		t.Fatal(out)
	}
	wantTyped(t, out, "store", 1, first)

	t.Run("another device", func(t *testing.T) {
		out := w.expect(200, "", "GET", accountDraft, "phone", "")
		wantTyped(t, out, "store", 1, first)
		if out["key"] != key {
			t.Fatal(out)
		}
	})
	t.Run("a lost answer", func(t *testing.T) {
		wantTyped(t, w.expect(200, "", "PUT", accountDraft, "laptop", draftBody("store", 0, first)), "store", 1, first)
	})
	t.Run("an older window", func(t *testing.T) {
		const second = `{"name":"Atlas 2","industry":"clothing"}`
		wantTyped(t, w.expect(200, "", "PUT", accountDraft, "phone", draftBody("store", 1, second)), "store", 2, second)
		w.expect(409, "STALE_DRAFT", "PUT", accountDraft, "laptop", draftBody("store", 1, `{"name":"Old"}`))
		w.expect(409, "STALE_DRAFT", "PUT", accountDraft, "laptop", draftBody("store", 7, `{"name":"Old"}`))
		// The sections do not disturb each other.
		wantTyped(t, w.expect(200, "", "PUT", accountDraft, "laptop", draftBody("sales", 0, `{"pickup":true}`)), "store", 2, second)
	})
	t.Run("parallel windows", func(t *testing.T) {
		got := w.race(6, func(i int) (int, map[string]any) {
			return w.call("PUT", accountDraft, "laptop", draftBody("telegram", 0, fmt.Sprintf(`{"name":"Bot %d"}`, i)))
		})
		if want := map[string]int{"200 ": 1, "409 STALE_DRAFT": 5}; !maps.Equal(got, want) {
			t.Fatal(got)
		}
		got = w.race(4, func(int) (int, map[string]any) {
			w.t.Helper()
			return w.call("PUT", accountDraft, "stranger", draftBody("store", 0, `{"name":"Mine"}`))
		})
		if want := map[string]int{"200 ": 4}; !maps.Equal(got, want) {
			t.Fatal(got)
		}
		w.count(2, "SELECT count(*) FROM tezroq.opening_drafts")
	})
	t.Run("another account", func(t *testing.T) {
		out := w.expect(200, "", "GET", accountDraft, "stranger", "")
		wantTyped(t, out, "store", 1, `{"name":"Mine"}`)
		if out["key"] == key {
			t.Fatal("two accounts have one key")
		}
	})
	t.Run("the server checks the fields", func(t *testing.T) {
		token := "987654321:" + strings.Repeat("A", 35)
		for _, x := range []struct {
			status              int
			code, field, answer string
		}{
			{400, "INVALID_JSON", "", `{`},
			{400, "INVALID_JSON", "", `{"section":"store","expected_version":2,"values":{},"token":"x"}`},
			{422, "INVALID_FIELD", "section", draftBody("payment", 0, `{}`)},
			{422, "INVALID_FIELD", "expected_version", `{"section":"store","values":{}}`},
			{422, "INVALID_FIELD", "values", draftBody("telegram", 1, `{"token":"`+token+`"}`)},
			{422, "INVALID_FIELD", "values", draftBody("store", 2, `{"name":7}`)},
			{422, "INVALID_FIELD", "values", draftBody("store", 2, `null`)},
			{422, "INVALID_FIELD", "values", `{"section":"store","expected_version":2}`},
			{422, "INVALID_FIELD", "name", draftBody("telegram", 1, `{"name":"`+token+`"}`)},
			{422, "INVALID_FIELD", "name", draftBody("product", 0, `{"name":"my `+token+`"}`)},
			{422, "INVALID_FIELD", "name", draftBody("store", 2, `{"name":"`+strings.Repeat("a", 121)+`"}`)},
			{422, "INVALID_FIELD", "industry", draftBody("store", 2, `{"industry":"bank"}`)},
			{422, "INVALID_FIELD", "mode", draftBody("telegram", 1, `{"mode":"token"}`)},
			{422, "INVALID_FIELD", "request_key", draftBody("product", 0, `{"request_key":"1"}`)},
			{422, "INVALID_FIELD", "payments", draftBody("sales", 1, `{"payments":[{"fulfillment":"pickup","method":"gold","timing":"","percent":"","amount_minor":""}]}`)},
			{413, "DRAFT_TOO_LARGE", "", draftBody("telegram", 1, `{"name":"`+strings.Repeat("a", 2100)+`"}`)},
			{413, "DRAFT_TOO_LARGE", "", draftBody("product", 0, `{"description":"`+strings.Repeat("a", 42<<10)+`"}`)},
			// The server adds the missing fields of each element.
			{413, "DRAFT_TOO_LARGE", "", draftBody("product", 0, `{"extras":[`+strings.Repeat("{},", 9999)+`{}]}`)},
			{413, "DRAFT_TOO_LARGE", "", draftBody("product", 0, `{"characteristics":[`+strings.Repeat("{},", 9999)+`{}]}`)},
		} {
			rec := w.send("PUT", accountDraft, "laptop", x.answer)
			if rec.Code != x.status || !strings.Contains(rec.Body.String(), `"`+x.code+`"`) || !strings.Contains(rec.Body.String(), x.field) {
				t.Errorf("%.120s: got %d %s", x.answer, rec.Code, rec.Body)
			}
			if strings.Contains(rec.Body.String(), token) {
				t.Error("the answer repeats a token")
			}
		}
		w.count(0, "SELECT count(*) FROM tezroq.opening_drafts WHERE sections::text ~ '[0-9]{5,}:[A-Za-z0-9_-]{30,}'")
	})
}

// The table accepts all the sections at their limits together.
func TestOpeningDraftSize(t *testing.T) {
	w, _ := draftWorld(t)
	w.device("draft", "laptop")
	// list fills the values with the element until one more is over the limit.
	list := func(limit int, start, element, end string) string {
		n := (limit - len(start) - len(end) + 1) / (len(element) + 1)
		return start + strings.TrimSuffix(strings.Repeat(element+",", n), ",") + end
	}
	const payment = `{"fulfillment":"pickup","method":"cash","timing":"","percent":"","amount_minor":""}`
	wide := func(n int) string { return strings.Repeat("\U0001F457", n) }
	for section, values := range map[string]string{
		"store":    `{"name":"` + wide(120) + `","industry":"clothing","preparation":"ready","variants":false,"date":false,"purchase":"self","address":"` + wide(63) + `","logo_media":"00000000-0000-4000-8000-000000000001"}`,
		"product":  list(32<<10, `{"variants":{"on":false,"attributes":[{"key":"","name":"","values":[`, `""`, `]}],"edits":{}}}`),
		"sales":    list(8<<10, `{"payments":[`, payment, `]}`),
		"telegram": `{"mode":"existing","name":"` + wide(64) + `","username":"` + wide(33) + `"}`,
	} {
		w.expect(200, "", "PUT", accountDraft, "laptop", draftBody(section, 0, values))
	}
	w.count(1, "SELECT count(*) FROM tezroq.opening_drafts WHERE octet_length(sections::text)>50000")
	// The limits of internal/commerce/setup/fields.go at the largest growth.
	const limits = (4 + 32 + 8 + 2) << 10
	if limits*4/3+512 > 65536 {
		t.Fatal("the sections do not fit into the table")
	}
}

func TestOpeningDraftStore(t *testing.T) {
	w, _ := draftWorld(t)
	w.device("draft", "laptop")
	w.device("draft", "phone")
	w.device("stranger", "stranger")
	const typed = `{"name":"Atlas ","industry":"clothing","address":"atlas-1"}`
	out := w.expect(200, "", "PUT", accountDraft, "laptop", draftBody("store", 0, typed))
	w.expect(200, "", "PUT", accountDraft, "laptop", draftBody("product", 0, `{"name":"Ko‘ylak"}`))
	key := out["key"].(string)
	// The limit must not hide a second store.
	w.exec("UPDATE tezroq.users SET max_owned_stores=5 WHERE email='draft@example.org'")

	got := w.race(6, func(i int) (int, map[string]any) {
		name := "Atlas"
		if i%2 == 1 {
			name = "Atlas 2"
		}
		return w.call("POST", openStore, []string{"laptop", "phone"}[i%2], fmt.Sprintf(`{"name":%q,"industry":"clothing"}`, name), "Idempotency-Key", key)
	})
	if want := map[string]int{"201 ": 6}; !maps.Equal(got, want) {
		t.Fatal(got)
	}
	w.count(1, "SELECT count(*) FROM tezroq.memberships m JOIN tezroq.users u ON u.id=m.user_id WHERE u.email='draft@example.org'")
	shop := w.id("SELECT m.store_id::text FROM tezroq.memberships m JOIN tezroq.users u ON u.id=m.user_id WHERE u.email='draft@example.org'")
	// The one creation also added the starter categories, each one time.
	w.count(1, "SELECT (count(*)>0 AND count(*)=count(DISTINCT name))::int FROM tezroq.categories WHERE store_id=$1", shop)
	// The refresh after a lost answer sends the key again.
	if out := w.expect(201, "", "POST", openStore, "phone", `{"name":"Later","industry":"other"}`, "Idempotency-Key", key); out["store_id"] != shop {
		t.Fatal(out)
	}
	path := "/api/v1/stores/" + shop + "/setup/draft"

	out = w.expect(200, "", "GET", path, "phone", "")
	if out["key"] != nil {
		t.Fatal(out)
	}
	wantTyped(t, out, "product", 1, `{"name":"Ko‘ylak"}`)
	version, values := typedIn(t, out, "store")
	if version != 2 || values["address"] != "atlas-1" || values["industry"] != nil {
		t.Fatal(out)
	}
	w.count(1, "SELECT count(*) FROM tezroq.opening_drafts WHERE store_id=$1", shop)
	w.count(0, "SELECT count(*) FROM tezroq.opening_drafts WHERE store_id IS NULL")
	// The window from before the creation cannot replace the moved values.
	w.expect(409, "STALE_DRAFT", "PUT", path, "laptop", draftBody("store", 1, `{"name":"Old"}`))

	t.Run("an account at its limit has no draft without a store", func(t *testing.T) {
		w.exec("UPDATE tezroq.users SET max_owned_stores=1 WHERE email='draft@example.org'")
		w.expect(409, "STORE_LIMIT", "PUT", accountDraft, "laptop", draftBody("store", 0, `{"name":"Second"}`))
		w.count(1, "SELECT count(*) FROM tezroq.opening_drafts")
	})
	t.Run("a failed creation keeps the draft", func(t *testing.T) {
		out := w.expect(200, "", "PUT", accountDraft, "stranger", draftBody("store", 0, `{"name":"Mine"}`))
		w.expect(422, "INVALID_INDUSTRY", "POST", openStore, "stranger", `{"name":"Mine","industry":"bank"}`, "Idempotency-Key", out["key"].(string))
		wantTyped(t, w.expect(200, "", "GET", accountDraft, "stranger", ""), "store", 1, `{"name":"Mine"}`)
	})
	t.Run("only the owner", func(t *testing.T) {
		w.operators()
		w.expect(404, "NOT_FOUND", "GET", "/api/v1/stores/"+planShopB+"/setup/draft", "phone", "")
		w.expect(404, "NOT_FOUND", "PUT", "/api/v1/stores/"+planShopB+"/setup/draft", "phone", draftBody("store", 0, "{}"))
		for _, role := range []string{"admin", "seller"} {
			name := "draft-" + role
			w.device(name, name)
			user := w.id("INSERT INTO tezroq.users(email) VALUES($1) RETURNING id", name+"@example.org")
			w.exec("INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) SELECT organization_id,id,$2,$3 FROM tezroq.stores WHERE id=$1", shop, user, role)
			w.exec("UPDATE tezroq.sessions SET (organization_id,store_id)=(SELECT organization_id,id FROM tezroq.stores WHERE id=$1) WHERE external_id=$2", shop, name+"@example.org")
			w.expect(403, "FORBIDDEN", "GET", path, name, "")
			w.expect(403, "FORBIDDEN", "PUT", path, name, draftBody("sales", 0, `{"pickup":true}`))
		}
		w.expect(200, "", "POST", platformPath+"/stores/"+shop+"/access", "root", "")
		w.expect(403, "FORBIDDEN", "GET", path, "root", "")
		w.expect(403, "FORBIDDEN", "PUT", path, "root", draftBody("sales", 0, `{"pickup":true}`))
		wantTyped(t, w.expect(200, "", "GET", path, "phone", ""), "sales", 0, "{}")
	})
	t.Run("row security", func(t *testing.T) {
		see := func(want int, actor, org, shop string) {
			t.Helper()
			err := pgx.BeginFunc(t.Context(), w.api, func(tx pgx.Tx) error {
				if err := tenant.Actor(t.Context(), tx, actor); err != nil {
					return err
				}
				if shop != "" {
					if err := tenant.Scope(t.Context(), tx, org, shop); err != nil {
						return err
					}
				}
				var n int
				if err := tx.QueryRow(t.Context(), "SELECT count(*) FROM tezroq.opening_drafts").Scan(&n); err != nil || n != want {
					t.Errorf("actor %s in %s sees %d drafts, want %d: %v", actor, shop, n, want, err)
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
		}
		user := func(email string) string {
			return w.id("SELECT id::text FROM tezroq.users WHERE email=$1", email+"@example.org")
		}
		org := w.id("SELECT organization_id::text FROM tezroq.stores WHERE id=$1", shop)
		see(1, user("draft"), org, shop)
		see(0, user("draft"), "", "")
		see(1, user("stranger"), "", "")
		see(0, user("draft-admin"), org, shop)
		see(0, user("draft-admin"), "", "")
		see(0, user("draft"), planOrgA, planShopA)
		if _, err := w.api.Exec(t.Context(), "DELETE FROM tezroq.opening_drafts"); err == nil || !strings.Contains(err.Error(), "permission denied") {
			t.Fatal(err)
		}
		if _, err := w.worker.Exec(t.Context(), "SELECT FROM tezroq.opening_drafts"); err == nil || !strings.Contains(err.Error(), "permission denied") {
			t.Fatal(err)
		}
	})
	t.Run("the launch ends the draft", func(t *testing.T) {
		w.exec("INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id) SELECT m.organization_id,m.store_id,1,'live',m.user_id FROM tezroq.memberships m WHERE m.store_id=$1 AND m.role='owner'", shop)
		w.count(0, "SELECT count(*) FROM tezroq.opening_drafts WHERE store_id=$1", shop)
		w.expect(409, "SETUP_COMPLETED", "PUT", path, "phone", draftBody("sales", 0, `{"pickup":true}`))
		wantTyped(t, w.expect(200, "", "GET", path, "phone", ""), "product", 0, "{}")
	})
}

// The key of the draft gives one product, and a key of the variant gives one receipt.
func TestOpeningDraftProduct(t *testing.T) {
	w, _ := draftWorld(t)
	shop, root := w.newShop("draft")
	w.device("draft", "phone")
	w.exec("UPDATE tezroq.sessions SET (organization_id,store_id)=(SELECT organization_id,id FROM tezroq.stores WHERE id=$1) WHERE external_id='draft@example.org'", shop)
	org := w.id("SELECT organization_id::text FROM tezroq.stores WHERE id=$1", shop)
	category := w.category(org, shop, "Main")
	const key = "00000000-1870-4000-8000-000000000001"
	path := root + "/setup/draft"
	out := w.expect(200, "", "PUT", path, "draft", draftBody("product", 0, `{"request_key":"`+key+`","name":"Atlas","stock":"5"}`))
	id := func(out map[string]any) any {
		return out["sections"].(map[string]any)["product"].(map[string]any)["product_id"]
	}
	if id(out) != nil {
		t.Fatal(out)
	}
	body := fmt.Sprintf(`{"category":%q,"name":"Atlas","unit":"dona"}`, category)
	got := w.race(6, func(i int) (int, map[string]any) {
		return w.call("POST", root+"/products", []string{"draft", "phone"}[i%2], body, "Idempotency-Key", key)
	})
	for answer := range got {
		if answer != "201 " && answer != "200 " {
			t.Fatal(got)
		}
	}
	w.count(1, "SELECT count(*) FROM tezroq.products WHERE store_id=$1", shop)
	product := w.id("SELECT id::text FROM tezroq.products WHERE store_id=$1", shop)
	// The answer of the creation was lost. The next device finds the product.
	if out := w.expect(200, "", "GET", path, "phone", ""); id(out) != product {
		t.Fatal(out)
	}
	w.expect(409, "IDEMPOTENCY_KEY_REUSED", "POST", root+"/products", "phone", strings.Replace(body, "Atlas", "Another", 1), "Idempotency-Key", key)

	variant := w.id("SELECT id::text FROM tezroq.variants WHERE product_id=$1", product)
	warehouse := w.id("SELECT id::text FROM tezroq.warehouses WHERE store_id=$1", shop)
	receipt := func(quantity string) string {
		return fmt.Sprintf(`{"kind":"receipt","warehouse_id":%q,"variant_id":%q,"quantity":%q}`, warehouse, variant, quantity)
	}
	got = w.race(6, func(i int) (int, map[string]any) {
		return w.call("POST", root+"/inventory/movements", []string{"draft", "phone"}[i%2], receipt("5"), "Idempotency-Key", "opening:"+variant)
	})
	for answer := range got {
		if answer != "201 " && answer != "409 REQUEST_IN_PROGRESS" {
			t.Fatal(got)
		}
	}
	w.expect(201, "", "POST", root+"/inventory/movements", "phone", receipt("5"), "Idempotency-Key", "opening:"+variant)
	w.expect(409, "CONFLICT", "POST", root+"/inventory/movements", "phone", receipt("7"), "Idempotency-Key", "opening:"+variant)
	w.count(5, "SELECT sum(on_hand)::int FROM tezroq.stock_balances WHERE variant_id=$1", variant)
}

// A double click and a lost answer leave one request and one bot.
func TestOpeningDraftBot(t *testing.T) {
	w, telegram := draftWorld(t)
	shop, root := w.newShop("draft")
	path := root + "/bot/managed"
	const settings = `{"name":"Atlas","username":"draft_shop_bot"}`
	got := w.race(4, func(int) (int, map[string]any) { return w.call("POST", path, "draft", settings) })
	if got["201 "] != 1 || got["201 "]+got["409 MANAGED_PENDING"] != 4 {
		t.Fatal(got)
	}
	w.count(1, "SELECT count(*) FROM tezroq.managed_bot_requests WHERE store_id=$1", shop)
	w.expect(200, "", "DELETE", path, "draft", "")
	request := w.expect(201, "", "POST", path, "draft", settings)["request"].(map[string]any)

	update := 0
	message := func(more string) {
		t.Helper()
		update++
		body := fmt.Sprintf(`{"update_id":%d,"message":{"message_id":%d,"date":%d,"chat":{"id":8701,"type":"private"},"from":{"id":8701},%s}}`, update, update, time.Now().Unix(), more)
		w.expect(200, "", "POST", "/api/v1/webhooks/telegram/9870", "", body, "X-Telegram-Bot-Api-Secret-Token", "draft-secret")
	}
	_, code, _ := strings.Cut(request["link"].(string), "?start=")
	message(fmt.Sprintf(`"text":%q`, "/start "+code))
	message(`"managed_bot_created":{"bot":{"id":9871,"is_bot":true,"username":"draft_shop_bot"}}`)
	confirm := fmt.Sprintf(`{"id":%q,"bot_id":"9871"}`, request["id"])
	got = w.race(4, func(int) (int, map[string]any) { return w.call("POST", path+"/confirm", "draft", confirm) })
	if got["200 "] == 0 {
		t.Fatal(got)
	}
	// The answer was lost, and the owner clicks again.
	w.expect(200, "", "POST", path+"/confirm", "draft", confirm)
	w.expect(409, "BOT_IN_USE", "POST", path, "draft", settings)
	w.count(1, "SELECT count(*) FROM tezroq.store_bots WHERE store_id=$1", shop)
	hooks := 0
	telegram.mu.Lock()
	for id, address := range telegram.hooks {
		if address != "" && id == "9871" {
			hooks++
		}
	}
	telegram.mu.Unlock()
	if hooks != 1 {
		t.Fatal("the bot has no webhook")
	}
	// The draft keeps what the owner typed, and never the token of the bot.
	w.expect(200, "", "PUT", root+"/setup/draft", "draft", draftBody("telegram", 0, `{"mode":"new","name":"Atlas","username":"draft_shop_bot"}`))
	w.count(0, "SELECT count(*) FROM tezroq.opening_drafts WHERE sections::text LIKE '%bbbbbbbb%'")
}

func TestOpeningDraftMigration(t *testing.T) {
	provider, super, _ := planDatabase(t)
	up := func() {
		t.Helper()
		if _, err := provider.UpTo(t.Context(), 119); err != nil {
			t.Fatal(err)
		}
	}
	state := func(want string) {
		t.Helper()
		var got string
		if err := super.QueryRow(t.Context(), `SELECT concat_ws(' ',to_regclass('tezroq.opening_drafts') IS NOT NULL,
 (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid=to_regclass('tezroq.opening_drafts')),
 pg_get_functiondef('tezroq.record_launch'::regproc) LIKE '%opening_drafts%')`).Scan(&got); err != nil || got != want {
			t.Fatalf("got %q want %q: %v", got, want, err)
		}
	}
	up()
	state("t t t")
	if _, err := provider.DownTo(t.Context(), 118); err != nil {
		t.Fatal(err)
	}
	state("f f")
	up()
	state("t t t")
}

func TestOpeningPanelGate(t *testing.T) {
	w, _ := draftWorld(t)
	shop, root := w.newShop("opening-gate")
	w.expect(403, "STORE_OPENING_REQUIRED", "GET", root+"/dashboard", "opening-gate", "")
	w.expect(403, "STORE_OPENING_REQUIRED", "GET", root+"/events", "opening-gate", "")
	w.expect(403, "STORE_OPENING_REQUIRED", "GET", "/api/v1/staff", "opening-gate", "")
	w.expect(200, "", "GET", root+"/setup", "opening-gate", "")
	w.expect(200, "", "GET", root+"/categories", "opening-gate", "")
	w.expect(200, "", "GET", root+"/inventory/warehouses", "opening-gate", "")
	w.expect(404, "STORE_NOT_FOUND", "GET", "/api/v1/stores/"+planShopA+"/dashboard", "opening-gate", "")
	// A previously launched store remains accessible even while closed.
	w.exec("UPDATE tezroq.store_setups SET launched_at=now() WHERE store_id=$1", shop)
	w.expect(200, "", "GET", root+"/dashboard", "opening-gate", "")
}
