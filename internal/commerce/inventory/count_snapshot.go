package inventory

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// CountSnapshot returns the physical and reserved stock for a count preview.
// With lock=true, it locks (or creates an initially zero) balance inside the
// caller's transaction so the subsequent count cannot overwrite unseen changes.
// The caller must commit only if its complete business operation succeeds.
func CountSnapshot(ctx context.Context, tx pgx.Tx, actor, org, shop, warehouse, variant string, lock bool) (physical, reserved string, err error) {
	if err = store.Scope(ctx, tx, actor, org, shop); err != nil {
		return
	}
	member, err := access.Load(ctx, tx, org, shop, actor)
	if err != nil {
		return "", "", err
	}
	var branch string
	if err = tx.QueryRow(ctx, "SELECT branch_id::text FROM tezroq.warehouses WHERE organization_id=$1 AND store_id=$2 AND id=$3", org, shop, warehouse).Scan(&branch); err != nil {
		return
	}
	if !member.Can(access.InventoryAdjust, access.Target{BranchID: branch}) {
		return "", "", ErrDenied
	}
	if lock {
		_, err = tx.Exec(ctx, `INSERT INTO tezroq.stock_balances(organization_id,store_id,warehouse_id,variant_id)
 VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, org, shop, warehouse, variant)
		if err != nil {
			return
		}
	}
	query := "SELECT on_hand::text,reserved::text FROM tezroq.stock_balances WHERE organization_id=$1 AND store_id=$2 AND warehouse_id=$3 AND variant_id=$4"
	if lock {
		query += " FOR UPDATE"
	}
	err = tx.QueryRow(ctx, query, org, shop, warehouse, variant).Scan(&physical, &reserved)
	if errors.Is(err, pgx.ErrNoRows) {
		return "0.000000", "0.000000", nil
	}
	return
}
