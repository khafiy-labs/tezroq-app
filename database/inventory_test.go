package database

import (
	"errors"
	"math/rand/v2"
	"strconv"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
)

func checkInventory(t *testing.T, tx pgx.Tx, product string) {
	ctx := t.Context()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	const warehouse = "e0000000-0000-4000-8000-000000000001"
	var other, variant string
	must(tx.QueryRow(ctx, `INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,name)
 SELECT organization_id,store_id,branch_id,'Second' FROM tezroq.warehouses WHERE id=$1 RETURNING id`, warehouse).Scan(&other))
	must(tx.QueryRow(ctx, "SELECT id FROM tezroq.variants WHERE product_id=$1 LIMIT 1", product).Scan(&variant))
	hand, held, moved := 0, 0, 0
	step := 0
	apply := func(kind string, n int) {
		t.Helper()
		step++
		m := inventory.Movement{Kind: kind, Warehouse: warehouse, Variant: variant, Quantity: strconv.Itoa(n)}
		if kind == "transfer" {
			m.Destination = other
		}
		run := func() error { return inventory.Apply(ctx, tx, seedMulti, seedAtlas, seedChil, strconv.Itoa(step), m) }
		h, r, d := hand, held, moved
		switch kind {
		case "receipt", "return":
			h += n
		case "issue":
			h -= n
		case "count":
			h = n
		case "reserve":
			r += n
		case "release":
			r -= n
		case "handover":
			h -= n
			r -= n
		case "transfer":
			h -= n
			d += n
		}
		if h < r || r < 0 {
			if err := run(); !errors.Is(err, inventory.ErrStock) {
				t.Fatalf("%d %s expected rejection, got %v", step, kind, err)
			}
		} else {
			must(run())
			if step <= 10 {
				must(run())
				m.Quantity = "999"
				if !errors.Is(run(), inventory.ErrConflict) {
					t.Fatal("key conflict accepted")
				}
			}
			hand, held, moved = h, r, d
		}
		var ok bool
		must(tx.QueryRow(ctx, `SELECT count(*)=CASE WHEN $3::int>0 THEN 2 ELSE 1 END AND
 bool_and(on_hand=dh AND reserved=dr AND on_hand=CASE WHEN warehouse_id=$1 THEN $2::int ELSE $3::int END
 AND reserved=CASE WHEN warehouse_id=$1 THEN $4::int ELSE 0 END)
 FROM tezroq.stock_balances LEFT JOIN
 (SELECT warehouse_id,variant_id,sum(hand_delta) dh,sum(reserved_delta) dr FROM tezroq.stock_movements GROUP BY warehouse_id,variant_id) m
 USING(warehouse_id,variant_id) WHERE variant_id=$5`, warehouse, hand, moved, held, variant).Scan(&ok))
		if !ok {
			t.Fatalf("ledger mismatch at %d %s", step, kind)
		}
	}
	apply("receipt", 10)
	apply("issue", 2)
	apply("count", 9)
	apply("transfer", 2)
	apply("reserve", 5)
	apply("transfer", 3)
	apply("release", 1)
	apply("handover", 4)
	apply("return", 1)
	rng := rand.New(rand.NewPCG(53, 11))
	kinds := []string{"receipt", "issue", "count", "transfer", "reserve", "release", "handover", "return"}
	for range 1000 {
		apply(kinds[rng.IntN(len(kinds))], 1+rng.IntN(10))
	}
}
