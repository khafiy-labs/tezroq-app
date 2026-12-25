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
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type DeadlineEdit struct {
	OrderID          string    `json:"order_id"`
	ExpectedVersion  int64     `json:"expected_version"`
	Deadline         time.Time `json:"deadline"`
	Reason           string    `json:"reason"`
	NoMoneyConfirmed bool      `json:"no_money_confirmed,omitempty"`
}

// ExtendDeadline follows the same lock order as settlement. The initial
// immutable order snapshot is not altered; the current hold and its audit
// revision change together. Retrying an accepted key does not extend twice.
func (s Service) ExtendDeadline(ctx context.Context, t pgx.Tx, actor, key string, e DeadlineEdit) (int, error) {
	reason := strings.TrimSpace(e.Reason)
	if strings.TrimSpace(key) == "" || len(key) > 128 || e.ExpectedVersion < 1 || reason == "" || len(reason) > 500 || e.Deadline.IsZero() {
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
	if !m.Can(access.OrderUpdate, access.Target{BranchID: order.BranchID}) {
		return 403, nil
	}
	body, err := json.Marshal(e)
	if err != nil {
		return 0, err
	}
	hash := sha256.Sum256(append([]byte("deadline/"), body...))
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
	if (order.PaymentMethod == "cash" && order.Status != "pending") || (order.PaymentMethod != "cash" && order.PaymentMethod != "transfer") || order.Status == "completed" || order.Status == "cancelled" {
		return 409, nil
	}
	old := time.Now()
	if order.Status == "pending" {
		old, err = inventory.CurrentHoldForUpdate(ctx, t, org, shop, order.ReservationID)
		if errors.Is(err, pgx.ErrNoRows) {
			return 409, nil
		}
		if err != nil {
			return 0, err
		}
	} else {
		summary, err := payment.OrderSummary(ctx, t, org, shop, e.OrderID)
		if err != nil {
			return 0, err
		}
		if summary.Status != payment.Rejected {
			return 409, nil
		}
		if summary.RetryUntil != nil && summary.RetryUntil.After(old) {
			old = *summary.RetryUntil
		}
	}
	if !e.Deadline.After(old) || !e.Deadline.After(time.Now()) || e.Deadline.After(time.Now().Add(365*24*time.Hour)) {
		return 422, nil
	}
	if e.NoMoneyConfirmed && (order.PaymentMethod != "transfer" || !m.Can(access.FinanceRecord, access.Target{BranchID: order.BranchID})) {
		return 403, nil
	}
	note := fmt.Sprintf("%s → %s", old.UTC().Format(time.RFC3339Nano), e.Deadline.UTC().Format(time.RFC3339Nano))
	added, err := q.AddTransition(ctx, dbsql.AddTransitionParams{ActorID: actor, Reason: "hold_deadline_extended: " + reason, Note: note, TransitionKey: key, TransitionHash: hash[:], OrganizationID: org, StoreID: shop, OrderID: e.OrderID, Version: e.ExpectedVersion, Status: order.Status})
	if err != nil {
		return 0, err
	}
	if added != 1 {
		return 409, nil
	}
	if order.PaymentMethod == "transfer" {
		if err = payment.AllowManualRetry(ctx, t, org, shop, e.OrderID, actor, reason, old, e.Deadline, e.NoMoneyConfirmed); err != nil {
			if errors.Is(err, payment.ErrDenied) {
				return 403, ErrForbidden
			}
			if errors.Is(err, payment.ErrConflict) {
				return 409, ErrConflict
			}
			return 0, err
		}
	}
	if order.Status != "pending" {
		return 200, nil
	}
	n, err := inventory.ExtendHold(ctx, t, org, shop, order.ReservationID, e.Deadline)
	if err != nil {
		return 0, err
	}
	if n != 1 {
		return 409, ErrConfig
	}
	return 200, nil
}
