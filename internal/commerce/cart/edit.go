package cart

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/location"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type AddressEdit struct {
	OrderID         string `json:"order_id"`
	ExpectedVersion int64  `json:"expected_version"`
	Address         string `json:"address"`
	Reason          string `json:"reason"`
	// Location is the confirmed point of the new address. Without it a changed
	// address becomes unconfirmed, and the same address keeps its point.
	Location *location.Input `json:"location,omitempty"`
}

// EditAddress appends a revision. The newest history row holds the current address.
// Return the HTTP status only after the caller commits its transaction.
func (s Service) EditAddress(ctx context.Context, t pgx.Tx, actor, key string, e AddressEdit) (int, error) {
	if strings.TrimSpace(key) == "" || len(key) > 128 || e.ExpectedVersion < 1 || strings.TrimSpace(e.Reason) == "" || strings.TrimSpace(e.Address) == "" {
		return http.StatusUnprocessableEntity, nil
	}
	point, err := e.Location.Confirm(time.Now())
	if err != nil {
		return http.StatusUnprocessableEntity, nil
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
	order, err := q.GetOrderBranch(ctx, dbsql.GetOrderBranchParams{OrganizationID: org, StoreID: shop, ID: e.OrderID})
	if errors.Is(err, pgx.ErrNoRows) {
		return http.StatusNotFound, nil
	}
	if err != nil {
		return 0, err
	}
	if !m.Can(access.OrderUpdate, access.Target{BranchID: order.BranchID}) {
		return http.StatusForbidden, nil
	}
	if point != nil && !order.Delivery {
		return http.StatusUnprocessableEntity, nil
	}
	body, err := json.Marshal(e)
	if err != nil {
		return 0, err
	}
	hash := sha256.Sum256(body)
	// A nil value is NULL. The JSON text null is a different value.
	var place json.RawMessage
	if point != nil {
		if place, err = json.Marshal(point); err != nil {
			return 0, err
		}
	}
	added, err := q.AddAddressEdit(ctx, dbsql.AddAddressEditParams{ActorID: actor, Reason: e.Reason, Address: e.Address, Location: place,
		EditKey: key, EditHash: hash[:], OrganizationID: org, StoreID: shop, OrderID: e.OrderID, Version: e.ExpectedVersion})
	if err != nil {
		return 0, err
	}
	if added == 0 {
		prior, err := q.GetEditHash(ctx, dbsql.GetEditHashParams{OrganizationID: org, StoreID: shop, ActorID: actor, EditKey: key})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return 0, err
		}
		if !bytes.Equal(prior, hash[:]) {
			return http.StatusConflict, nil
		}
	}
	return http.StatusOK, nil
}
