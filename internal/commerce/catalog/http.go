package catalog

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type result map[string]any

var invalid = errors.New("invalid input")
var conflict = errors.New("version conflict")
var forbidden = errors.New("forbidden")
var reused = errors.New("idempotency key reused")

func failure(r *http.Request, out any, err error) error {
	if transaction.Retryable(err) {
		return err
	}

	if err == nil {
		return nil
	}
	var full *plan.Refusal
	if errors.As(err, &full) {
		p := full.Problem()
		p.Request = middleware.GetReqID(r.Context())
		return p
	}
	var db *pgconn.PgError
	errors.As(err, &db)
	var taken *SKUTakenError
	status, code := 500, "CATALOG_FAILED"
	switch {
	case errors.Is(err, pricing.ErrPriceChanged):
		status, code = 409, "PRICE_CHANGED"
	case errors.Is(err, store.ErrProductLimit):
		status, code = 422, "PRODUCT_LIMIT"
	case errors.Is(err, pgx.ErrNoRows), errors.Is(err, store.ErrNotMember):
		status, code = 404, "NOT_FOUND"
	case err == forbidden, errors.Is(err, plan.ErrDenied):
		status, code = 403, "FORBIDDEN"
	case errors.Is(err, plan.ErrSuspended):
		status, code = 403, "STORE_SUSPENDED"
	case errors.Is(err, ErrPrice):
		status, code = 409, "PRICE_REQUIRED"
	case errors.As(err, &taken):
		status, code = 409, "SKU_TAKEN"
	case err == reused:
		status, code = 409, "IDEMPOTENCY_KEY_REUSED"
	case err == conflict, db != nil && db.Code == "23505":
		status, code = 409, "CONFLICT"
	case err == invalid, err == ErrSearch, db != nil && (strings.HasPrefix(db.Code, "22") || strings.HasPrefix(db.Code, "23")):
		status, code = 422, "INVALID_INPUT"
	}
	if code != "PRICE_CHANGED" {
		out = nil
	}
	p := api.NewProblem(r, "catalog", status, code)
	p.Extra = map[string]any{"current": out}
	if taken != nil {
		p.Fields = []any{result{"path": "sku", "value": taken.SKU}}
	}
	return p
}

type input struct {
	Extras map[string]pricing.Extra `json:"extras"`
	Product
	// These fields shadow the ones of Product to tell an empty value from a missing one.
	Barcode, Description    *string
	Characteristics         *[]Characteristic
	ProductID               string  `json:"product_id"`
	Parent                  *string `json:"parent_id"`
	Media                   *string `json:"media_id"`
	Price                   *string `json:"price_minor"`
	Active                  *bool   `json:"active"`
	Options                 map[string]string
	Status, Prefix, Version string
	Lines                   []pricing.Selection
}

func sellerRequest(w http.ResponseWriter, r *http.Request, tx pgx.Tx, user string, s *login.Seller, kind string) (any, error) {
	ctx, method := r.Context(), r.Method
	if s.StoreID != chi.URLParam(r, "store_id") {
		return nil, pgx.ErrNoRows
	}
	if err := store.Scope(ctx, tx, user, s.OrganizationID, s.StoreID); err != nil {
		return nil, err
	}
	m, err := access.Load(ctx, tx, s.OrganizationID, s.StoreID, user)
	if err != nil {
		return nil, err
	}
	read := method == "GET" || strings.HasPrefix(kind, "prices/")
	if read && !m.Allows(access.CatalogRead) || !read && !m.Allows(access.CatalogWrite) {
		return nil, forbidden
	}
	a := Writer{tx, s.OrganizationID, s.StoreID, user, m}
	if method == "GET" {
		out, err := a.read(r, kind, false, m.Allows(access.ProductCostRead), m.Permissions[access.InventoryRead] == access.ScopeStore)
		if err != nil || kind != "categories" {
			return out, err
		}
		return a.localizeCategories(ctx, out, r.URL.Query().Get("locale"))
	}
	var b input
	if method != "DELETE" {
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
		dec.DisallowUnknownFields()
		if dec.Decode(&b) != nil || dec.Decode(new(any)) != io.EOF {
			return nil, invalid
		}
	}
	if b.Barcode != nil {
		b.Product.Barcode = *b.Barcode
	}
	if b.Description != nil {
		text, err := cleanDescription(*b.Description)
		if err != nil {
			return nil, err
		}
		b.Description, b.Product.Description = &text, text
	}
	if b.Characteristics != nil {
		list, err := cleanCharacteristics(*b.Characteristics)
		if err != nil {
			return nil, err
		}
		b.Characteristics, b.Product.Characteristics = &list, list
	}
	for id, extra := range b.Extras {
		if kind != "variants" || strings.TrimSpace(id) == "" || extra.Minor < 0 {
			return nil, invalid
		}
	}
	if kind == "images" && method != "DELETE" && b.Media == nil {
		return nil, invalid
	}
	if (kind == "categories" || kind == "images") && b.Media != nil && *b.Media != "" {
		// Only the owner of an upload can choose it.
		err := store.AttachMedia(ctx, tx, a.org, a.shop, user, []string{*b.Media})
		if errors.Is(err, store.ErrMediaUnavailable) {
			if kind == "images" {
				return nil, pgx.ErrNoRows
			}
			return nil, invalid
		}
		if err != nil {
			return nil, err
		}
	}
	if read {
		return a.price(ctx, b, kind == "prices/confirm")
	}
	id := chi.URLParam(r, "id")
	var reserved *string
	if key := r.Header.Get("Idempotency-Key"); key != "" && method == "POST" && (kind == "products" || kind == "products/{id}/copy") {
		product, repeated, err := a.claim(ctx, key, []any{kind, id, b.Product, b.Prefix})
		if err != nil || repeated {
			return result{"id": product}, err
		}
		reserved = &product
	}
	if id == "" {
		return a.create(ctx, kind, reserved, b)
	}
	return a.edit(ctx, kind, id, r.Header.Get("If-Match"), method, reserved, b)
}

// claim reserves the identifier of a new product for the key. A repeated request
// gets the identifier of the first one. Parallel requests wait here.
func (a Writer) claim(ctx context.Context, key string, request []any) (id string, repeated bool, err error) {
	if len(key) > 128 || strings.TrimSpace(key) != key {
		return "", false, invalid
	}
	raw, err := json.Marshal(request)
	if err != nil {
		return "", false, err
	}
	digest := sha256.Sum256(raw)
	q := dbsql.New(a.tx)
	id, err = q.ClaimProductRequest(ctx, dbsql.ClaimProductRequestParams{OrganizationID: a.org, StoreID: a.shop, UserID: a.actor, Key: key, Digest: digest[:]})
	if !errors.Is(err, pgx.ErrNoRows) {
		return id, false, err
	}
	first, err := q.GetProductRequest(ctx, dbsql.GetProductRequestParams{OrganizationID: a.org, StoreID: a.shop, UserID: a.actor, Key: key})
	if err != nil {
		return "", false, err
	}
	if !bytes.Equal(first.Digest, digest[:]) {
		return "", false, reused
	}
	return first.ProductID, true, nil
}

func Register(router chi.Router, h store.Handler) {
	importRoute(router, h)
	const base = "/api/v1/stores/{store_id}/"
	for _, kind := range []string{"products", "categories", "variants", "attributes", "images", "prices/calculate", "prices/confirm", "products/{id}/copy"} {
		for _, method := range []string{"GET", "POST", "PATCH", "DELETE"} {
			path := base + kind
			if strings.Contains(kind, "/") && method != "POST" {
				continue
			}
			if method == "PATCH" || method == "DELETE" {
				path += "/{id}"
			}
			handler := func(w http.ResponseWriter, r *http.Request) {
				status := 200
				if method == "POST" && !strings.HasPrefix(kind, "prices/") {
					status = 201
				}
				h.SellerStatus(w, r, method != "GET", status, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
					out, err := sellerRequest(w, r, tx, user, s, kind)
					if err == nil && method == "GET" {
						a := Writer{tx: tx, org: s.OrganizationID, shop: s.StoreID, actor: user}
						if page, ok := out.(Page); ok {
							a.signImages(r.Context(), h.Media, page)
						} else if kind == "categories" {
							a.signCategories(r.Context(), h.Media, out)
						}
					}
					return out, failure(r, out, err)
				})
			}
			router.MethodFunc(method, path, handler)
			if method == "GET" {
				router.Get(path+"/{id}", handler)
			}
		}
	}
	// Bound concurrent anonymous searches to protect the shared connection pool.
	capacity := 1
	if h.DB != nil {
		capacity = max(1, int(h.DB.Config().MaxConns)/2)
	}
	public := func(capacity int, read func(*http.Request, Writer) (any, error)) http.HandlerFunc {
		return api.NewLimiter(capacity).Wrap("catalog", "RATE_LIMITED", func(w http.ResponseWriter, r *http.Request) {
			ctx := r.Context()
			var out any
			var a Writer
			err := pgx.BeginFunc(ctx, h.DB, func(tx pgx.Tx) error {
				a.tx = tx
				slug := chi.URLParam(r, "slug")
				if _, err := tx.Exec(ctx, "SELECT set_config('app.shop_slug',$1,true)", slug); err != nil {
					return err
				}
				if err := tx.QueryRow(ctx, "SELECT organization_id,id FROM tezroq.stores WHERE slug=$1", slug).Scan(&a.org, &a.shop); err != nil {
					return err
				}
				err := tenant.Scope(ctx, tx, a.org, a.shop)
				if err != nil {
					return err
				}
				sales, err := store.LoadSales(ctx, tx, a.org, a.shop)
				if err != nil {
					return err
				}
				if err := bot.CheckDraft(r, tx, a.org, a.shop, sales.State); err != nil {
					return err
				}
				out, err = read(r, a)
				return err
			})
			if err != nil {
				if transaction.Retryable(err) {
					err = conflict
				}
				failure(r, nil, err).(api.Problem).WriteError(w)
				return
			}
			a.signImages(ctx, h.Media, out)
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(out)
		})
	}
	products := public(capacity, func(r *http.Request, a Writer) (any, error) {
		out, err := a.read(r, "products", true, false, false)
		if err != nil {
			return nil, err
		}
		switch v := out.(type) {
		case Page:
			return a.showcase(r.Context(), v)
		case result:
			var currency string
			err = a.tx.QueryRow(r.Context(), "SELECT currency FROM tezroq.stores WHERE id=$1", a.shop).Scan(&currency)
			v["currency"] = currency
			// The price zero is agreed later, so a buyer never sees it as a sum.
			variants, _ := v["variants"].([]any)
			for _, variant := range variants {
				if shown, ok := variant.(map[string]any); ok && shown["price_minor"] == "0" {
					shown["price_minor"] = nil
				}
			}
		}
		return out, err
	})
	router.Get("/api/v1/shop/{slug}/products", products)
	router.Get("/api/v1/shop/{slug}/products/{id}", products)
	// A separate limit keeps category requests from the product requests.
	router.Get("/api/v1/shop/{slug}/categories", public(max(1, capacity/2), func(r *http.Request, a Writer) (any, error) {
		return a.showcaseCategories(r.Context(), r.URL.Query().Get("locale"))
	}))
}

func (a Writer) price(ctx context.Context, b input, confirm bool) (any, error) {
	if len(b.Lines) == 0 || len(b.Lines) > 100 || confirm && b.Version == "" {
		return nil, invalid
	}
	book := pricing.Book{}
	terms := pricing.Terms{}
	for i, line := range b.Lines {
		var rate pricing.Rate
		err := a.tx.QueryRow(ctx, `SELECT p.unit,s.currency,v.price_minor,v.extras FROM tezroq.variants v JOIN tezroq.products p ON p.id=v.product_id JOIN tezroq.stores s ON s.id=v.store_id WHERE v.id=$1 AND v.price_minor IS NOT NULL FOR SHARE OF v,p`, line.VariantID).Scan(&rate.Unit, &rate.Currency, &rate.Minor, &rate.Extras)
		if err != nil {
			return nil, err
		}
		book[line.VariantID] = rate
		terms.Lines = append(terms.Lines, pricing.OrderLine{ID: strconv.Itoa(i), Selection: line})
	}
	var e pricing.Estimate
	var err error
	if confirm {
		e, err = book.Confirm(terms, time.Now(), b.Version)
	} else {
		e, err = book.Estimate(terms, time.Now())
	}
	if err != nil && err != pricing.ErrPriceChanged {
		return nil, invalid
	}
	money := func(x int64) Money { return Money{strconv.FormatInt(x, 10), e.Merchandise.Currency} }
	lines := []Money{}
	for _, x := range e.Merchandise.Lines {
		lines = append(lines, money(x))
	}
	return result{"total": money(e.Total), "lines": lines, "version": e.Version}, err
}

// Only registered resource names can select SQL identifiers.
var tables = map[string]string{"products": "products", "categories": "categories", "variants": "variants", "attributes": "attributes", "images": "product_media"}

func (a Writer) read(r *http.Request, kind string, public, cost, stocked bool) (any, error) {
	ctx := r.Context()
	id := chi.URLParam(r, "id")
	q := r.URL.Query()
	limit := 25
	if q.Has("limit") {
		limit, _ = strconv.Atoi(q.Get("limit"))
		if limit < 1 || limit > 100 {
			return nil, invalid
		}
	}
	if kind == "products" && id == "" {
		if public {
			if q.Get("status") != "" && q.Get("status") != "published" {
				return nil, invalid
			}
			q.Set("status", "published")
		}
		return search(ctx, a.tx, a.org, a.shop, Search{Query: q.Get("q"), Limit: limit, Category: q.Get("category_id"), Status: q.Get("status"), Cursor: q.Get("cursor"), OldestFirst: q.Get("order") == "asc", Stock: q.Get("stock"), Stocked: stocked}, !public, cost)
	}
	fields := map[string]string{"products": "name,category_id,unit,status,description,characteristics", "categories": "name,parent_id,media_id", "attributes": "name", "variants": "product_id,sku,barcode,combination,price_minor::text,extras,active", "images": "product_id,media_id"}[kind]
	where := "true"
	if public {
		fields = "name,category_id,unit,description,characteristics"
		where = "status='published'"
	} else if kind == "products" && cost {
		fields += ",CASE WHEN cost_minor IS NOT NULL THEN jsonb_build_object('amount_minor',cost_minor::text,'currency','UZS') END AS cost"
	}
	if kind == "products" {
		private, shown := "", " AND active"
		if !public {
			private, shown = ",'sku',sku,'barcode',barcode,'version',xmin::text,'active',active", ""
			fields += `,(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'media_id',media_id,'version',xmin::text) ORDER BY id),'[]') FROM tezroq.product_media WHERE product_id=products.id) AS product_images`
		}
		fields += `,ARRAY(SELECT media_id FROM tezroq.product_media WHERE product_id=products.id ORDER BY id) AS images,
 (SELECT jsonb_agg(jsonb_build_object('id',id,'combination',combination,'price_minor',price_minor::text,'extras',extras` + private + `) ORDER BY id) FROM tezroq.variants WHERE product_id=products.id` + shown + `) AS variants`
	}
	sql := "SELECT to_jsonb(x) FROM (SELECT id,xmin::text AS version," + fields + " FROM tezroq." + tables[kind] + " WHERE " + where
	if id != "" {
		var row result
		err := a.tx.QueryRow(ctx, sql+" AND id=$1) x", id).Scan(&row)
		return row, err
	}
	rows, err := a.tx.Query(ctx, sql+" AND id>coalesce(nullif($1,'')::uuid,'00000000-0000-0000-0000-000000000000') ORDER BY id LIMIT $2) x", q.Get("cursor"), limit+1)
	if err != nil {
		return nil, err
	}
	items, err := pgx.CollectRows(rows, pgx.RowTo[result])
	if err != nil {
		return nil, err
	}
	next := ""
	if len(items) > limit {
		items = items[:limit]
		next = items[limit-1]["id"].(string)
	}
	return result{"items": items, "next_cursor": next}, nil
}

func (a Writer) create(ctx context.Context, kind string, reserved *string, b input) (any, error) {
	var id string
	var err error
	switch kind {
	case "categories":
		id, err = a.Category(ctx, b.Name, b.Parent)
		if err == nil && b.Media != nil {
			_, err = a.tx.Exec(ctx, "UPDATE tezroq.categories SET media_id=nullif($2,'')::uuid WHERE id=$1", id, *b.Media)
		}
	case "products":
		id, err = a.insert(ctx, reserved, b.Product)
	case "attributes":
		err = a.tx.QueryRow(ctx, "INSERT INTO tezroq.attributes(organization_id,store_id,name) VALUES($1,$2,$3) RETURNING id", a.org, a.shop, b.Name).Scan(&id)
	case "variants":
		if err = a.permit(ctx, plan.AddSKU, 1, ""); err != nil {
			return nil, err
		}
		if id, err = a.add(ctx, b.ProductID, Variant{SKU: b.SKU, Barcode: b.Product.Barcode, Options: b.Options}); err != nil {
			return nil, err
		}
		price := dbsql.PriceVariantParams{OrganizationID: a.org, StoreID: a.shop, ID: id}
		if b.Price != nil {
			minor, err := strconv.ParseInt(*b.Price, 10, 64)
			if err != nil {
				return nil, invalid
			}
			price.PriceMinor = &minor
		}
		if b.Extras != nil {
			if price.Extras, err = json.Marshal(b.Extras); err != nil {
				return nil, err
			}
		}
		if err = dbsql.New(a.tx).PriceVariant(ctx, price); err == nil {
			err = a.priced(ctx, nil, &id)
		}
	case "images":
		if err = a.permit(ctx, plan.AddImage, 1, b.ProductID); err != nil {
			return nil, err
		}
		err = a.tx.QueryRow(ctx, `INSERT INTO tezroq.product_media(organization_id,store_id,product_id,media_id)
 SELECT organization_id,store_id,$1,id FROM tezroq.media WHERE id=$2 AND expires_at IS NULL AND mime LIKE 'image/%' RETURNING id`, b.ProductID, b.Media).Scan(&id)
	}
	return result{"id": id}, err
}

func (a Writer) edit(ctx context.Context, kind, id, match, method string, reserved *string, b input) (any, error) {
	if kind == "products/{id}/copy" {
		kind = "products"
	}
	table := "tezroq." + tables[kind]
	// Serialize category moves so the cycle trigger sees concurrent moves.
	if kind == "categories" && method == "PATCH" {
		if _, err := a.tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", a.shop); err != nil {
			return nil, err
		}
	}
	var version string
	if err := a.tx.QueryRow(ctx, "SELECT xmin::text FROM "+table+" WHERE id=$1 FOR UPDATE", id).Scan(&version); err != nil {
		return nil, err
	}
	if match == "" {
		return nil, invalid
	}
	if strings.Trim(match, "\"") != version {
		return nil, conflict
	}
	if method == "POST" {
		copyID, err := a.duplicate(ctx, reserved, id, b.Prefix)
		return result{"id": copyID}, err
	}
	if method == "DELETE" {
		var statements []string
		switch kind {
		case "products":
			statements = []string{"DELETE FROM tezroq.option_values WHERE variant_id IN (SELECT id FROM tezroq.variants WHERE product_id=$1)", "DELETE FROM tezroq.variants WHERE product_id=$1", "DELETE FROM tezroq.product_media WHERE product_id=$1", "DELETE FROM tezroq.products WHERE id=$1"}
		case "variants":
			statements = []string{"DELETE FROM tezroq.option_values WHERE variant_id=$1", "DELETE FROM tezroq.variants WHERE id=$1"}
		case "categories":
			statements = []string{"DELETE FROM tezroq.categories WHERE id=$1"}
		case "attributes":
			statements = []string{"DELETE FROM tezroq.attributes WHERE id=$1"}
		case "images":
			statements = []string{"DELETE FROM tezroq.product_media WHERE id=$1"}
		}
		for _, sql := range statements {
			if _, err := a.tx.Exec(ctx, sql, id); err != nil {
				return nil, err
			}
		}
		return result{"id": id}, nil
	}
	var err error
	switch kind {
	case "products":
		if b.Status != "" {
			if b.Status != "published" && b.Status != "archived" {
				return nil, invalid
			}
			if err = a.Transition(ctx, id, b.Status); err == nil {
				err = a.priced(ctx, &id, nil)
			}
		} else {
			_, err = a.tx.Exec(ctx, `UPDATE tezroq.products SET name=coalesce(nullif($2,''),name),category_id=coalesce(nullif($3,'')::uuid,category_id),unit=coalesce(nullif($4,''),unit),
 description=coalesce($5,description),characteristics=coalesce($6::jsonb,characteristics) WHERE id=$1`, id, b.Name, b.Category, b.Unit, b.Description, b.Characteristics)
		}
	case "categories":
		// A missing field keeps its value. An empty one moves the category to the top level or removes the image.
		_, err = a.tx.Exec(ctx, `UPDATE tezroq.categories SET name=coalesce(nullif($2,''),name),
 parent_id=CASE WHEN $3::text IS NULL THEN parent_id ELSE nullif($3,'')::uuid END,
 media_id=CASE WHEN $4::text IS NULL THEN media_id ELSE nullif($4,'')::uuid END WHERE id=$1`, id, b.Name, b.Parent, b.Media)
	case "attributes":
		tag, e := a.tx.Exec(ctx, "UPDATE tezroq.attributes SET name=$2 WHERE id=$1 AND NOT EXISTS(SELECT FROM tezroq.option_values WHERE attribute_id=$1)", id, b.Name)
		err = e
		if e == nil && tag.RowsAffected() == 0 {
			return nil, conflict
		}
	case "images":
		tag, e := a.tx.Exec(ctx, "UPDATE tezroq.product_media SET media_id=$2 WHERE id=$1 AND EXISTS(SELECT FROM tezroq.media WHERE id=$2 AND expires_at IS NULL AND mime LIKE 'image/%')", id, b.Media)
		err = e
		if e == nil && tag.RowsAffected() == 0 {
			return nil, pgx.ErrNoRows
		}
	case "variants":
		if b.Active != nil && *b.Active {
			active, err := dbsql.New(a.tx).IsVariantActive(ctx, dbsql.IsVariantActiveParams{OrganizationID: a.org, StoreID: a.shop, ID: id})
			if err != nil {
				return nil, err
			}
			if !active {
				if err := a.permit(ctx, plan.AddSKU, 1, ""); err != nil {
					return nil, err
				}
			}
		}
		_, err = a.tx.Exec(ctx, "UPDATE tezroq.variants SET sku=coalesce(nullif($2,''),sku),barcode=CASE WHEN $3::text IS NULL THEN barcode ELSE nullif($3,'') END,price_minor=coalesce($4,price_minor),extras=coalesce($5,extras),active=coalesce($6,active) WHERE id=$1", id, b.SKU, b.Barcode, b.Price, b.Extras, b.Active)
		if err = skuTaken(err, b.SKU); err == nil && (b.Price != nil || b.Active != nil) {
			err = a.priced(ctx, nil, &id)
		}
	}
	return result{"id": id}, err
}
