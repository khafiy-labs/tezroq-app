package cart

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type CourierAction struct {
	Action          string `json:"action"`
	Assignee        string `json:"assignee,omitempty"`
	CashAuthorized  bool   `json:"cash_authorized,omitempty"`
	ExpectedVersion int64  `json:"expected_version"`
	Reason          string `json:"reason"`
	AmountMinor     int64  `json:"amount_minor,omitempty"`
	PaymentID       string `json:"payment_id,omitempty"`
}

type courierTask = dbsql.GetCourierTaskRow

func getCourierTask(ctx context.Context, t pgx.Tx, org, shop, id string) (*courierTask, error) {
	v, err := dbsql.New(t).GetCourierTask(ctx, dbsql.GetCourierTaskParams{OrganizationID: org, StoreID: shop, OrderID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &v, nil
}

func (s Service) CourierAction(ctx context.Context, t pgx.Tx, actor, key, id string, b CourierAction) (int, error) {
	b.Reason = strings.TrimSpace(b.Reason)
	if !returnKey(key) || b.ExpectedVersion < 1 || b.Reason == "" || len(b.Reason) > 500 {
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
	branch, err := q.GetOrderBranch(ctx, dbsql.GetOrderBranchParams{OrganizationID: org, StoreID: shop, ID: id})
	if err != nil {
		return 0, err
	}
	if !branch.Delivery {
		return 409, nil
	}
	v, err := getCourierTask(ctx, t, org, shop, id)
	if err != nil {
		return 0, err
	}
	target := access.Target{BranchID: o.BranchID}
	if v != nil {
		target.AssigneeID = v.Assignee
	}
	operator := m.Can(access.OrderUpdate, target)
	courier := m.Role == "courier" && v != nil && m.Can(access.DeliveryUpdate, target)
	cashier := m.Can(access.FinanceRecord, target)
	// Check current scope before returning any prior success to a reassigned courier.
	if !operator && !courier && !(b.Action == "settle_cash" && cashier) {
		return 404, nil
	}
	if b.Action == "assign" && (!operator || b.Assignee == "" || b.CashAuthorized && !cashier) {
		return 403, nil
	}
	if b.Action != "assign" && (b.Assignee != "" || b.CashAuthorized) {
		return 422, nil
	}
	if b.Action != "collect_cash" && b.AmountMinor != 0 || b.Action != "settle_cash" && b.PaymentID != "" {
		return 422, nil
	}
	hash := returnHash("courier", id, b)
	prior, err := q.GetTransitionHash(ctx, dbsql.GetTransitionHashParams{OrganizationID: org, StoreID: shop, ActorID: actor, TransitionKey: key})
	if err == nil {
		if bytes.Equal(prior, hash) {
			return 200, nil
		}
		return 409, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return 0, err
	}
	// Cash custody is handled after the physical delivery, including after an
	// order has completed. Returning goods may continue after cancellation.
	next := ""
	switch b.Action {
	case "assign":
		active, err := activeExternalCourier(ctx, t, org, shop, id)
		if err != nil {
			return 0, err
		}
		if active {
			return 409, nil
		}
		if o.Status != "ready" || v != nil && v.Status != "assigned" && v.Status != "on_road" {
			return 409, nil
		}
		member, err := access.Load(ctx, t, org, shop, b.Assignee)
		if errors.Is(err, access.ErrNotMember) {
			return 422, nil
		}
		if err != nil {
			return 0, err
		}
		if member.Support || member.Role != "courier" || !member.Can(access.DeliveryUpdate, access.Target{BranchID: o.BranchID, AssigneeID: b.Assignee}) {
			return 422, nil
		}
		// An outstanding COD balance cannot be sent to a courier without cash authority.
		paid, err := q.GetPaidTotal(ctx, id)
		if err != nil {
			return 0, err
		}
		if o.PaymentMethod == "cash" && paid < o.Total && !b.CashAuthorized {
			return 409, nil
		}
		if b.CashAuthorized && o.PaymentMethod != "cash" {
			return 422, nil
		}
		next = "assigned"
		if v != nil {
			next = v.Status
		}
	case "dispatch":
		if !operator || o.Status != "ready" || v == nil || v.Status != "assigned" {
			return 409, nil
		}
		paid, err := q.GetPaidTotal(ctx, id)
		if err != nil {
			return 0, err
		}
		if o.PaymentMethod == "cash" && paid < o.Total && !v.CashAuthorized {
			return 409, nil
		}
		next = "on_road"
	case "deliver", "fail":
		if (!operator && !courier) || o.Status != "ready" || v == nil || v.Status != "on_road" {
			return 409, nil
		}
		if b.Action == "deliver" {
			next = "delivered"
		} else {
			next = "failed"
		}
	case "returning":
		if (!operator && !courier) || v == nil || v.Status != "failed" {
			return 409, nil
		}
		next = "returning"
	case "collect_cash":
		if !courier || v.Status != "delivered" || !v.CashAuthorized || o.Status != "ready" || b.AmountMinor <= 0 || o.PaymentMethod != "cash" {
			return 409, nil
		}
	case "settle_cash":
		if !cashier || v == nil || b.PaymentID == "" {
			return 403, nil
		}
	default:
		return 422, nil
	}
	n, err := q.AddTransition(ctx, dbsql.AddTransitionParams{ActorID: actor, Reason: "courier/" + b.Action + ": " + b.Reason, Assignee: b.Assignee, TransitionKey: key, TransitionHash: hash, OrganizationID: org, StoreID: shop, OrderID: id, Version: b.ExpectedVersion, Status: o.Status})
	if err != nil {
		return 0, err
	}
	if n != 1 {
		return 409, nil
	}
	switch b.Action {
	case "assign":
		err = q.AssignCourierTask(ctx, dbsql.AssignCourierTaskParams{OrganizationID: org, StoreID: shop, OrderID: id, Assignee: b.Assignee, CashAuthorized: b.CashAuthorized})
	case "dispatch":
		if err = inventory.TransitionOrder(ctx, t, org, shop, o.ReservationID, actor, "completed"); err != nil {
			return 409, err
		}
		err = q.DispatchCourierTask(ctx, dbsql.DispatchCourierTaskParams{OrganizationID: org, StoreID: shop, OrderID: id})
	case "deliver", "fail", "returning":
		err = q.SetCourierTaskStatus(ctx, dbsql.SetCourierTaskStatusParams{OrganizationID: org, StoreID: shop, OrderID: id, Status: next})
	case "collect_cash":
		currency, err := q.GetCourierCashCurrency(ctx, dbsql.GetCourierCashCurrencyParams{OrganizationID: org, StoreID: shop, ID: id})
		if err != nil {
			return 0, err
		}
		receiptKey := "courier/" + hex.EncodeToString(hash)
		rec := payment.Recorder{Organization: org, Store: shop, Actor: actor}
		receipt, err := rec.RecordCourierCash(ctx, t, receiptKey, receiptKey, payment.Amount{Order: id, Currency: currency, Minor: b.AmountMinor})
		if errors.Is(err, payment.ErrConflict) || errors.Is(err, payment.ErrClosed) {
			return 409, ErrConflict
		}
		if errors.Is(err, payment.ErrDenied) {
			return 403, ErrForbidden
		}
		if err != nil {
			return 0, err
		}
		err = q.RecordCourierCash(ctx, dbsql.RecordCourierCashParams{OrganizationID: org, StoreID: shop, OrderID: id, PaymentID: receipt, CourierID: actor})
		if err != nil {
			return 0, err
		}
	case "settle_cash":
		tag, e := q.SettleCourierCash(ctx, dbsql.SettleCourierCashParams{OrganizationID: org, StoreID: shop, OrderID: id, PaymentID: b.PaymentID, ActorID: &actor})
		if e != nil {
			return 0, e
		}
		if tag != 1 {
			return 409, ErrConflict
		}
	}
	if err == nil {
		err = s.publishChange(ctx, t, id)
	}
	return 200, err
}
