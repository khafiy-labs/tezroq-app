package cart

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

var returnQuantity = regexp.MustCompile(`^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$`)

type ReturnApproval struct {
	LineNo   int32  `json:"line_no"`
	Quantity string `json:"quantity"`
	Reason   string `json:"reason"`
}
type ReturnReceipt struct {
	WarehouseID  string `json:"warehouse_id"`
	GoodQuantity string `json:"good_quantity"`
}

func quantityDecimal(v string, zero bool) (pgtype.Numeric, bool) {
	var n pgtype.Numeric
	if !returnQuantity.MatchString(v) || (!zero && strings.Trim(v, "0.") == "") {
		return n, false
	}
	err := n.Scan(v)
	return n, err == nil
}
func returnHash(values ...any) []byte {
	b, _ := json.Marshal(values)
	h := sha256.Sum256(b)
	return h[:]
}
func returnKey(key string) bool {
	return len(key) > 0 && len(key) <= 128 && strings.TrimSpace(key) == key
}

func (s Service) ApproveReturn(ctx context.Context, t pgx.Tx, actor, key, id string, b ReturnApproval) (result, int, error) {
	b.Reason = strings.TrimSpace(b.Reason)
	qty, valid := quantityDecimal(b.Quantity, false)
	if !valid || !returnKey(key) || b.LineNo < 1 || b.Reason == "" || len(b.Reason) > 500 {
		return nil, 422, nil
	}
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	if err := store.Scope(ctx, t, actor, org, shop); err != nil {
		return nil, 0, err
	}
	m, err := access.Load(ctx, t, org, shop, actor)
	if err != nil {
		return nil, 0, err
	}
	q := dbsql.New(t)
	o, err := q.LockOrder(ctx, dbsql.LockOrderParams{OrganizationID: org, StoreID: shop, ID: id})
	if err != nil {
		return nil, 0, err
	}
	if !m.Can(access.OrderUpdate, access.Target{BranchID: o.BranchID}) {
		return nil, 403, nil
	}
	hash := returnHash(id, b)
	prior, err := q.FindReturnRequest(ctx, dbsql.FindReturnRequestParams{OrganizationID: org, StoreID: shop, ActorID: actor, RequestKey: key})
	if err == nil {
		if !bytes.Equal(prior.RequestHash, hash) {
			return nil, 409, nil
		}
		return result{"return_id": prior.ID, "amount_minor": prior.AmountMinor}, 200, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, 0, err
	}
	handed, err := q.OrderHasHandover(ctx, dbsql.OrderHasHandoverParams{OrganizationID: org, StoreID: shop, OrderID: id})
	if err != nil {
		return nil, 0, err
	}
	if !handed {
		courier, err := getCourierTask(ctx, t, org, shop, id)
		if err != nil {
			return nil, 0, err
		}
		if courier == nil || courier.Status != "returning" && courier.Status != "delivered" {
			return nil, 409, nil
		}
	}
	row, err := q.ApproveReturnLine(ctx, dbsql.ApproveReturnLineParams{OrganizationID: org, StoreID: shop, OrderID: id, LineNo: b.LineNo, Quantity: qty, ActorID: actor, Reason: b.Reason, RequestKey: key, RequestHash: hash})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, 409, nil
	}
	if err != nil {
		return nil, 0, err
	}
	return result{"return_id": row.ID, "amount_minor": row.AmountMinor}, 200, nil
}

func (s Service) ReceiveReturn(ctx context.Context, t pgx.Tx, actor, key, id, rid string, b ReturnReceipt) (int, error) {
	qty, valid := quantityDecimal(b.GoodQuantity, true)
	if !valid || !returnKey(key) || b.WarehouseID == "" {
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
	o, err := q.LockOrder(ctx, dbsql.LockOrderParams{OrganizationID: org, StoreID: shop, ID: id})
	if err != nil {
		return 0, err
	}
	if !m.Can(access.OrderRead, access.Target{BranchID: o.BranchID}) {
		return 403, nil
	}
	branch, err := q.GetReturnWarehouseBranch(ctx, dbsql.GetReturnWarehouseBranchParams{OrganizationID: org, StoreID: shop, ID: b.WarehouseID})
	if err != nil {
		return 0, err
	}
	if !m.Can(access.InventoryAdjust, access.Target{BranchID: branch}) {
		return 403, nil
	}
	row, err := q.GetReturnLine(ctx, dbsql.GetReturnLineParams{OrganizationID: org, StoreID: shop, OrderID: id, ID: rid})
	if err != nil {
		return 0, err
	}
	hash := returnHash(id, rid, b)
	if row.ReceivedAt != nil {
		if row.ReceivedBy == actor && row.ReceiveKey != nil && *row.ReceiveKey == key && bytes.Equal(row.ReceiveHash, hash) {
			return 200, nil
		}
		return 409, nil
	}
	if (row.Unit == "dona" || row.Unit == "piece" || row.Unit == "pcs") && strings.Contains(strings.TrimRight(b.GoodQuantity, "0"), ".") && !strings.HasSuffix(strings.TrimRight(b.GoodQuantity, "0"), ".") {
		return 422, nil
	}
	n, err := q.AcceptReturnStock(ctx, dbsql.AcceptReturnStockParams{OrganizationID: org, StoreID: shop, OrderID: id, ID: rid, ActorID: &actor, WarehouseID: &b.WarehouseID, GoodQuantity: qty, ReceiveKey: &key, ReceiveHash: hash})
	if err != nil {
		var pg *pgconn.PgError
		if errors.As(err, &pg) && pg.Code == "23505" {
			return 409, ErrConflict
		}
		return 0, err
	}
	if n != 1 {
		return 409, nil
	}
	if strings.Trim(b.GoodQuantity, "0.") != "" {
		if err = inventory.Apply(ctx, t, actor, org, shop, "return/"+rid, inventory.Movement{Kind: "return", Warehouse: b.WarehouseID, Variant: row.VariantID, Quantity: b.GoodQuantity}); err != nil {
			return 0, err
		}
	}
	// A returned shipment is closed only when the entire shipped quantity
	// has been physically checked, including damaged goods (good_quantity=0).
	err = q.CloseCourierReturn(ctx, dbsql.CloseCourierReturnParams{OrganizationID: org, StoreID: shop, OrderID: id})
	return 200, err
}
