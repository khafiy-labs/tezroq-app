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
	var branch string
	var delivery bool
	err = t.QueryRow(ctx, `SELECT branch_id,recipient_phone IS NOT NULL FROM tezroq.orders WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND branch_id IS NOT NULL`, org, shop, e.OrderID).Scan(&branch, &delivery)
	if errors.Is(err, pgx.ErrNoRows) {
		return http.StatusNotFound, nil
	}
	if err != nil {
		return 0, err
	}
	if !m.Can(access.OrderUpdate, access.Target{BranchID: branch}) {
		return http.StatusForbidden, nil
	}
	if point != nil && !delivery {
		return http.StatusUnprocessableEntity, nil
	}
	body, err := json.Marshal(e)
	if err != nil {
		return 0, err
	}
	hash := sha256.Sum256(body)
	tag, err := t.Exec(ctx, `INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason,address,location,assignee,edit_key,edit_hash)
 SELECT organization_id,store_id,order_id,version+1,$5,status,$6,$7,
 CASE WHEN $10::jsonb IS NOT NULL THEN $10::jsonb WHEN btrim(address)=btrim($7) THEN location END,assignee,$8,$9 FROM tezroq.order_history
 WHERE organization_id=$1 AND store_id=$2 AND order_id=$3 AND version=$4 AND status='pending'
 ON CONFLICT DO NOTHING`, org, shop, e.OrderID, e.ExpectedVersion, actor, e.Reason, e.Address, key, hash[:], point)
	if err != nil {
		return 0, err
	}
	if tag.RowsAffected() == 0 {
		var prior []byte
		err = t.QueryRow(ctx, `SELECT edit_hash FROM tezroq.order_history WHERE organization_id=$1 AND store_id=$2 AND actor_id=$3 AND edit_key=$4`, org, shop, actor, key).Scan(&prior)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return 0, err
		}
		if !bytes.Equal(prior, hash[:]) {
			return http.StatusConflict, nil
		}
	}
	return http.StatusOK, nil
}
