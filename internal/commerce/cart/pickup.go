package cart

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

func pickupView(ctx context.Context, t pgx.Tx, org, shop, id string) (*dbsql.GetPickupRow, error) {
	v, err := dbsql.New(t).GetPickup(ctx, dbsql.GetPickupParams{OrganizationID: org, StoreID: shop, OrderID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &v, nil
}

// SweepPickups opens a durable operator task once. No inventory mutation,
// order cancellation, chat outreach or money action occurs on pickup expiry.
func SweepPickups(ctx context.Context, p *pgxpool.Pool) error {
	rows, err := dbsql.New(p).DuePickups(ctx)
	if err != nil {
		return err
	}
	var first error
	for _, r := range rows {
		err = transaction.WithinRetryableTx(ctx, p, func(t pgx.Tx) error {
			if err := tenant.Scope(ctx, t, r.OrganizationID, r.StoreID); err != nil {
				return err
			}
			_, err := dbsql.New(t).MarkPickupOverdue(ctx, dbsql.MarkPickupOverdueParams{OrganizationID: r.OrganizationID, StoreID: r.StoreID, OrderID: r.OrderID})
			return err
		})
		if err != nil && first == nil {
			first = err
		}
	}
	return first
}

type PickupTimeEdit struct {
	OrderID         string    `json:"order_id"`
	ExpectedVersion int64     `json:"expected_version"`
	Appointment     time.Time `json:"appointment"`
	Reason          string    `json:"reason"`
}

// EditPickupTime records a later agreed pickup time as an audited order revision.
// The original ready_at and duration do not change when terms are edited.
func (s Service) EditPickupTime(ctx context.Context, t pgx.Tx, actor, key string, e PickupTimeEdit) (int, error) {
	reason := strings.TrimSpace(e.Reason)
	if strings.TrimSpace(key) == "" || len(key) > 128 || e.ExpectedVersion < 1 || reason == "" || len(reason) > 500 || e.Appointment.IsZero() {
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
	o, err := q.LockOrder(ctx, dbsql.LockOrderParams{OrganizationID: org, StoreID: shop, ID: e.OrderID})
	if errors.Is(err, pgx.ErrNoRows) {
		return 404, nil
	}
	if err != nil {
		return 0, err
	}
	if !m.Can(access.OrderUpdate, access.Target{BranchID: o.BranchID}) {
		return 403, nil
	}
	body, err := json.Marshal(e)
	if err != nil {
		return 0, err
	}
	hash := sha256.Sum256(append([]byte("pickup-time/"), body...))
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
	v, err := pickupView(ctx, t, org, shop, e.OrderID)
	if err != nil {
		return 0, err
	}
	if o.Status != "ready" || v == nil || v.HandedAt != nil || v.CancelledAt != nil {
		return 409, nil
	}
	if !e.Appointment.After(time.Now()) || e.Appointment.After(time.Now().Add(365*24*time.Hour)) {
		return 422, nil
	}
	prev := v.ReadyAt
	if v.AgreedAt != nil {
		prev = *v.AgreedAt
	}
	note := fmt.Sprintf("%s → %s", prev.UTC().Format(time.RFC3339Nano), e.Appointment.UTC().Format(time.RFC3339Nano))
	n, err := q.AddTransition(ctx, dbsql.AddTransitionParams{ActorID: actor, Reason: "pickup_time_agreed: " + reason, Note: note, TransitionKey: key, TransitionHash: hash[:], OrganizationID: org, StoreID: shop, OrderID: e.OrderID, Version: e.ExpectedVersion, Status: o.Status})
	if err != nil {
		return 0, err
	}
	if n != 1 {
		return 409, nil
	}
	n, err = q.ReschedulePickup(ctx, dbsql.ReschedulePickupParams{OrganizationID: org, StoreID: shop, OrderID: e.OrderID, Appointment: e.Appointment})
	if err != nil {
		return 0, err
	}
	if n != 1 {
		return 409, ErrConflict
	}
	return 200, s.publishChange(ctx, t, e.OrderID)
}
