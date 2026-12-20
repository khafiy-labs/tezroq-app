// Disposable adapter for service operations without public HTTP routes.
// Never publish this port. Tenant selection and identities are synthetic.
package main

import (
	"context"
	"crypto/md5"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/pricing"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Match PostgreSQL md5(text)::uuid in v1.sql.
func id(key string) string {
	b := md5.Sum([]byte(key))
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func main() {
	if os.Getenv("DATABASE_URL") != "postgres://tezroq_api@postgres/postgres?sslmode=disable" {
		log.Fatal("requires disposable compose stack")
	}
	pool, err := database.Open(context.Background(), os.Getenv("DATABASE_URL"), database.API, "1", 5*time.Second)
	if err != nil {
		log.Fatal("pool unavailable")
	}
	defer pool.Close()
	router := chi.NewRouter()
	store.Handler{DB: pool}.Register(router)
	router.Get("/metrics", func(w http.ResponseWriter, r *http.Request) { fmt.Fprintln(w, pool.Stat().AcquireDuration()) })
	router.Post("/load/{op}/{n}/{key}", func(w http.ResponseWriter, r *http.Request) {
		op, n, key := chi.URLParam(r, "op"), chi.URLParam(r, "n"), chi.URLParam(r, "key")
		org, shop, actor := id("org"+n), id("store"+n), id("actor"+n)
		ctx := r.Context()
		var result any
		err := database.WithinTx(ctx, pool, func(tx pgx.Tx) error {
			if op == "checkout" {
				variant := id("variant1")
				s := cart.Service{Scope: cart.Scope{OrganizationID: org, StoreID: shop, Currency: "UZS"}, Book: pricing.Book{variant: {Currency: "UZS", Unit: "pcs", Minor: 100}}}
				d, e := s.Manual([]cart.ManualLine{{ID: "a", Item: pricing.Selection{VariantID: variant, Quantity: "1", Unit: "pcs"}}})
				if e != nil {
					return e
				}
				result, e = s.Checkout(ctx, tx, actor, key, cart.CheckoutRequest{Draft: d, Warehouse: id("warehouse" + n), Contact: "fixture", Address: "fixture", PricingRevision: d.Estimate.Version})
				return e
			}
			if e := store.Scope(ctx, tx, actor, org, shop); e != nil {
				return e
			}
			if op == "stock" {
				var units int
				e := tx.QueryRow(ctx, "SELECT (on_hand-reserved)::int FROM tezroq.stock_balances WHERE organization_id=$1 AND store_id=$2 AND warehouse_id=$3 AND variant_id=$4", org, shop, id("warehouse"+n), id("variant1")).Scan(&units)
				result = units
				return e
			}
			q := catalog.Search{Limit: 20}
			if op == "search" {
				q.Query = "Product 12"
			}
			page, e := catalog.Public(ctx, tx, org, shop, q)
			if e == nil && len(page.Items) == 0 {
				return fmt.Errorf("empty catalog")
			}
			result = page
			return e
		})
		if err != nil {
			log.Printf("%s: %T", op, err)
			w.WriteHeader(500)
			return
		}
		json.NewEncoder(w).Encode(result)
	})
	log.Fatal(http.ListenAndServe(":8080", router))
}
