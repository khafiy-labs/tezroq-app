package cart

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/modules/quote"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"strings"
)

type Transition struct {
	OrderID, Status, Reason, Note, Assignee string
	ExpectedVersion                         int64
}

// OrderFacts must come from trusted services in the same transaction, never request JSON.
type OrderFacts struct {
	Paid, RequiredAdvance int64
	SlotAvailable, Quick  bool
	Fulfillment           string
}

func (f OrderFacts) permits(from, to string, total int64) bool {
	switch to {
	case "pending":
		return from == "draft"
	case "confirmed":
		return from == "pending" && f.RequiredAdvance >= 0 && f.Paid >= f.RequiredAdvance && f.SlotAvailable
	case "processing":
		return from == "confirmed"
	case "ready":
		return from == "processing" || from == "confirmed" && f.Quick
	case "completed":
		return from == "ready" && f.Paid == total && (f.Fulfillment == "picked_up" || f.Fulfillment == "delivered")
	case "cancelled":
		return from == "pending" || from == "confirmed" || from == "processing" || from == "ready"
	case "":
		return from != "completed" && from != "cancelled"
	}
	return false
}

// TransitionOrder appends one revision. Roll back on error, including inventory conflicts.
func (s Service) TransitionOrder(ctx context.Context, t pgx.Tx, actor, key string, e Transition, f OrderFacts) (int, error) {
	if strings.TrimSpace(key) == "" || len(key) > 128 || e.ExpectedVersion < 1 || strings.TrimSpace(e.Reason) == "" || (e.Status == "" && strings.TrimSpace(e.Note) == "" && e.Assignee == "") {
		return 422, nil
	}
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	if err := store.Scope(ctx, t, actor, org, shop); err != nil {
		return 0, err
	}
	m, err := access.Load(ctx, t, org, shop, actor)
	if err != nil {
		return 0, err
	}
	var branch, from, res, method string
	var total, advance int64
	err = t.QueryRow(ctx, `SELECT branch_id,status,reservation_id,total,required_advance,coalesce(payment_method,'') FROM tezroq.orders WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND branch_id IS NOT NULL FOR UPDATE`, org, shop, e.OrderID).Scan(&branch, &from, &res, &total, &advance, &method)
	if errors.Is(err, pgx.ErrNoRows) {
		return 404, nil
	}
	if err != nil {
		return 0, err
	}
	target := access.Target{BranchID: branch}
	if !m.Can(access.OrderUpdate, target) {
		return 403, nil
	}
	body, err := json.Marshal(e)
	if err != nil {
		return 0, err
	}
	hash := sha256.Sum256(body)
	var prior []byte
	err = t.QueryRow(ctx, `SELECT transition_hash FROM tezroq.order_history WHERE organization_id=$1 AND store_id=$2 AND actor_id=$3 AND transition_key=$4`, org, shop, actor, key).Scan(&prior)
	if err == nil {
		if bytes.Equal(prior, hash[:]) {
			return 200, nil
		}
		return 409, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return 0, err
	}
	// Transfers with no separate advance require the full sum before
	// preparation. A submitted but unreviewed image is not a payment.
	if e.Status == "confirmed" && (method == "transfer" || method == "click") {
		if advance == 0 {
			advance = total
		}
		f.RequiredAdvance = advance
		f.Paid, err = paidTotal(ctx, t, e.OrderID)
		if err != nil {
			return 0, err
		}
	}
	if !f.permits(from, e.Status, total) {
		return 409, nil
	}
	if e.Assignee != "" {
		a, err := access.Load(ctx, t, org, shop, e.Assignee)
		if errors.Is(err, access.ErrNotMember) {
			return 422, nil
		}
		if err != nil {
			return 0, err
		}
		if a.Support || !a.Can(access.OrderRead, target) {
			return 422, nil
		}
	}
	tag, err := t.Exec(ctx, `INSERT INTO tezroq.order_history
 (organization_id,store_id,order_id,version,actor_id,previous_status,status,reason,address,location,internal_note,assignee,refund_required,transition_key,transition_hash)
 SELECT organization_id,store_id,order_id,version+1,$5,status,coalesce(nullif($6,''),status),$7,address,location,nullif($8,''),coalesce(nullif($9,'')::uuid,assignee),$10,$11,$12
 FROM tezroq.order_history WHERE organization_id=$1 AND store_id=$2 AND order_id=$3 AND version=$4 AND status=$13
 ON CONFLICT DO NOTHING`, org, shop, e.OrderID, e.ExpectedVersion, actor, e.Status, e.Reason, e.Note, e.Assignee, e.Status == "cancelled" && f.Paid > 0, key, hash[:], from)
	if err != nil {
		return 0, err
	}
	if tag.RowsAffected() != 1 {
		return 409, nil
	}
	switch e.Status {
	case "":
		return 200, nil
	case "confirmed", "cancelled", "completed":
		if e.Status == "confirmed" && f.Paid > 0 {
			res, err = inventory.RefreshOrder(ctx, t, org, shop, res, actor)
			if err != nil {
				return 409, err
			}
		}
		if err = inventory.TransitionOrder(ctx, t, org, shop, res, actor, e.Status); err != nil {
			if errors.Is(err, inventory.ErrStock) {
				return 409, err
			}
			return 0, err
		}
	}
	_, err = t.Exec(ctx, `UPDATE tezroq.orders SET status=$4,reservation_id=$5,stock_review_at=CASE WHEN $4 IN ('confirmed','cancelled') THEN NULL ELSE stock_review_at END WHERE organization_id=$1 AND store_id=$2 AND id=$3`, org, shop, e.OrderID, e.Status, res)
	if err == nil && e.Status == "confirmed" {
		err = quote.Convert(ctx, t, org, shop, e.OrderID)
	}
	for _, hook := range s.Changed {
		if err == nil {
			err = hook(ctx, t, org, shop, actor, e.OrderID, e.Status)
		}
	}
	return 200, err
}
