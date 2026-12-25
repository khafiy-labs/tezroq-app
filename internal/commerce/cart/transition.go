package cart

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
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
	q := dbsql.New(t)
	order, err := q.LockOrder(ctx, dbsql.LockOrderParams{OrganizationID: org, StoreID: shop, ID: e.OrderID})
	if errors.Is(err, pgx.ErrNoRows) {
		return 404, nil
	}
	if err != nil {
		return 0, err
	}
	from, res, total, advance := order.Status, order.ReservationID, order.Total, order.RequiredAdvance
	target := access.Target{BranchID: order.BranchID}
	if !m.Can(access.OrderUpdate, target) {
		return 403, nil
	}
	body, err := json.Marshal(e)
	if err != nil {
		return 0, err
	}
	hash := sha256.Sum256(body)
	prior, err := q.GetTransitionHash(ctx, dbsql.GetTransitionHashParams{OrganizationID: org, StoreID: shop, ActorID: actor, TransitionKey: key})
	if err == nil {
		if bytes.Equal(prior, hash[:]) {
			return 200, nil
		}
		return 409, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return 0, err
	}
	pickup, pickupErr := q.GetPickup(ctx, dbsql.GetPickupParams{OrganizationID: org, StoreID: shop, OrderID: e.OrderID})
	hasPickup := pickupErr == nil
	if pickupErr != nil && !errors.Is(pickupErr, pgx.ErrNoRows) {
		return 0, pickupErr
	}
	courier, err := getCourierTask(ctx, t, org, shop, e.OrderID)
	if err != nil {
		return 0, err
	}
	// An unresolved external claim cannot be cancelled/completed by the
	// generic status button. No automatic external dispatch is implemented.
	if e.Status == "completed" || e.Status == "cancelled" || e.Assignee != "" {
		active, err := activeExternalCourier(ctx, t, org, shop, e.OrderID)
		if err != nil {
			return 0, err
		}
		if active {
			return 409, nil
		}
	}
	// Internal courier assignment and custody can only change through the
	// dedicated lifecycle. A generic status button cannot consume stock twice.
	if courier != nil {
		if e.Assignee != "" {
			return 409, nil
		}
		if e.Status == "completed" {
			if courier.Status != "delivered" {
				return 409, nil
			}
			f.Fulfillment = "delivered"
			f.Paid, err = q.GetPaidTotal(ctx, e.OrderID)
			if err != nil {
				return 0, err
			}
		}
		if e.Status == "cancelled" && courier.Status != "assigned" && courier.Status != "failed" && courier.Status != "returning" && courier.Status != "returned" {
			return 409, nil
		}
	}
	if e.Status == "handed_over" {
		if !hasPickup || from != "ready" || pickup.HandedAt != nil || pickup.CancelledAt != nil {
			return 409, nil
		}
		n, err := q.AddTransition(ctx, dbsql.AddTransitionParams{ActorID: actor, Reason: "pickup_handover: " + e.Reason, Note: e.Note, TransitionKey: key, TransitionHash: hash[:], OrganizationID: org, StoreID: shop, OrderID: e.OrderID, Version: e.ExpectedVersion, Status: from})
		if err != nil {
			return 0, err
		}
		if n != 1 {
			return 409, nil
		}
		if err = inventory.TransitionOrder(ctx, t, org, shop, res, actor, "completed"); err != nil {
			return 409, err
		}
		n, err = q.RecordPickupHandover(ctx, dbsql.RecordPickupHandoverParams{OrganizationID: org, StoreID: shop, OrderID: e.OrderID, ActorID: &actor})
		if err != nil {
			return 0, err
		}
		if n != 1 {
			return 409, ErrConflict
		}
		return 200, nil
	}
	if hasPickup && e.Status == "cancelled" && pickup.HandedAt != nil {
		return 409, nil
	}
	if hasPickup && e.Status == "completed" {
		if pickup.HandedAt == nil || pickup.CancelledAt != nil {
			return 409, nil
		}
		f.Fulfillment = "picked_up"
		f.Paid, err = q.GetPaidTotal(ctx, e.OrderID)
		if err != nil {
			return 0, err
		}
	}
	// Transfers with no separate advance require the full sum before
	// preparation. A submitted but unreviewed image is not a payment.
	if e.Status == "confirmed" && (order.PaymentMethod == "transfer" || order.PaymentMethod == "click") {
		if advance == 0 {
			advance = total
		}
		f.RequiredAdvance = advance
		f.Paid, err = q.GetPaidTotal(ctx, e.OrderID)
		if err != nil {
			return 0, err
		}
	}
	if e.Status == "completed" {
		returned, err := q.GetApprovedReturnsTotal(ctx, dbsql.GetApprovedReturnsTotalParams{OrganizationID: org, StoreID: shop, OrderID: e.OrderID})
		if err != nil {
			return 0, err
		}
		total = max(0, total-returned)
	}
	if !f.permits(from, e.Status, total) {
		return 409, nil
	}
	if e.Status == "ready" {
		if err = quote.RequireProductionReady(ctx, t, org, shop, e.OrderID); err != nil {
			if errors.Is(err, quote.ErrProductionNotReady) {
				return 409, err
			}
			return 0, err
		}
	}
	if e.Assignee != "" {
		a, err := access.Load(ctx, t, org, shop, e.Assignee)
		if errors.Is(err, access.ErrNotMember) {
			return 422, nil
		}
		if err != nil {
			return 0, err
		}
		if a.Support || a.Role == "courier" || !a.Can(access.OrderRead, target) {
			return 422, nil
		}
	}
	added, err := q.AddTransition(ctx, dbsql.AddTransitionParams{ActorID: actor, NextStatus: e.Status, Reason: e.Reason, Note: e.Note, Assignee: e.Assignee,
		RefundRequired: e.Status == "cancelled" && f.Paid > 0, TransitionKey: key, TransitionHash: hash[:],
		OrganizationID: org, StoreID: shop, OrderID: e.OrderID, Version: e.ExpectedVersion, Status: from})
	if err != nil {
		return 0, err
	}
	if added != 1 {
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
		if e.Status == "confirmed" {
			if err = inventory.CheckOrderCapacity(ctx, t, org, shop, res); err != nil {
				return 409, err
			}
			if err = quote.VerifyOrderDate(ctx, t, org, shop, e.OrderID); err != nil {
				return 409, err
			}
		}
		courierConsumed := courier != nil && courier.Status != "assigned" && courier.Status != "cancelled"
		if !(hasPickup && e.Status == "completed") && !courierConsumed {
			if err = inventory.TransitionOrder(ctx, t, org, shop, res, actor, e.Status); err != nil {
				if errors.Is(err, inventory.ErrStock) {
					return 409, err
				}
				return 0, err
			}
		}
	}
	err = q.SetOrderStatus(ctx, dbsql.SetOrderStatusParams{Status: e.Status, ReservationID: res, OrganizationID: org, StoreID: shop, ID: e.OrderID})
	if err == nil && e.Status == "ready" {
		_, err = q.StartPickup(ctx, dbsql.StartPickupParams{OrganizationID: org, StoreID: shop, OrderID: e.OrderID})
	}
	if err == nil && e.Status == "cancelled" && courier != nil && courier.Status == "assigned" {
		err = q.CancelCourierTask(ctx, dbsql.CancelCourierTaskParams{OrganizationID: org, StoreID: shop, OrderID: e.OrderID})
	}
	if err == nil && e.Status == "cancelled" && hasPickup {
		err = q.CancelPickup(ctx, dbsql.CancelPickupParams{OrganizationID: org, StoreID: shop, OrderID: e.OrderID})
	}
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
