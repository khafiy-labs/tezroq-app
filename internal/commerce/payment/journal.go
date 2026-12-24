package payment

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// Disbursement records a confirmed money movement. Expense needs a branch,
// register and currency. Refund inherits them from Payment. Reversal takes
// only Original, Source and Reason and always offsets the whole entry.
type Disbursement struct {
	Kind, Source, Reason, Branch, Register, Currency, Payment, Original string
	Minor                                                               int64
}

type postingMode int

const (
	direct postingMode = iota
	holdRefund
	confirmRefund
	cancelRefund
	providerHold
	providerConfirm
	providerCancel
)

func (r Recorder) Post(ctx context.Context, t pgx.Tx, d Disbursement) (string, error) {
	return r.post(ctx, t, d, direct)
}

// ReserveRefund commits capacity without moving cash or inventory.
// Confirm with Post using the same actor, source, payment, reason and amount.
func (r Recorder) ReserveRefund(ctx context.Context, t pgx.Tx, d Disbursement) (string, error) {
	if d.Kind != "refund" {
		return "", ErrInvalid
	}
	return r.post(ctx, t, d, holdRefund)
}

func (r Recorder) post(ctx context.Context, t pgx.Tx, d Disbursement, mode postingMode) (string, error) {
	remote := mode == providerHold || mode == providerConfirm || mode == providerCancel
	switch mode {
	case providerHold:
		mode = holdRefund
	case providerConfirm:
		mode = confirmRefund
	case providerCancel:
		mode = cancelRefund
	}
	if !validRef(d.Source) || !validRef(d.Reason) {
		return "", ErrInvalid
	}
	org, shop := r.Organization, r.Store
	if err := store.Scope(ctx, t, r.Actor, org, shop); err != nil {
		return "", err
	}
	m, err := access.Load(ctx, t, org, shop, r.Actor)
	if err != nil {
		return "", err
	}
	account := "expense"
	var available int64
	var orderID string
	switch d.Kind {
	case "expense":
		if d.Payment != "" || d.Original != "" || d.Minor <= 0 || d.Currency != "UZS" || (d.Register != "cash" && d.Register != "bank") {
			return "", ErrInvalid
		}
	case "refund":
		if d.Payment == "" || d.Original != "" || d.Minor <= 0 {
			return "", ErrInvalid
		}
		err = t.QueryRow(ctx, `SELECT o.branch_id,p.method,p.currency,p.amount_minor,o.id::text,
 CASE WHEN EXISTS(SELECT FROM tezroq.order_handovers h WHERE (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id)) THEN 'returns' ELSE 'advance' END
 FROM tezroq.payments p JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.id)=(p.organization_id,p.store_id,p.order_id)
 WHERE p.organization_id=$1 AND p.store_id=$2 AND p.id=$3 FOR UPDATE OF o,p`, org, shop, d.Payment).Scan(&d.Branch, &d.Register, &d.Currency, &available, &orderID, &account)
	case "reversal":
		if d.Original == "" || d.Payment != "" || d.Minor != 0 {
			return "", ErrInvalid
		}
		err = t.QueryRow(ctx, `SELECT branch_id,register,currency,amount_minor,account,coalesce(payment_id::text,'')
 FROM tezroq.disbursements WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND kind<>'reversal'`, org, shop, d.Original).Scan(&d.Branch, &d.Register, &d.Currency, &d.Minor, &account, &d.Payment)
	default:
		return "", ErrInvalid
	}
	if err != nil {
		return "", err
	}
	action := access.FinanceRecord
	if d.Payment != "" {
		action = access.OrderRefund
		if d.Kind == "reversal" {
			err = t.QueryRow(ctx, `SELECT o.id::text FROM tezroq.payments p JOIN tezroq.orders o ON (p.organization_id,p.store_id,p.order_id)=(o.organization_id,o.store_id,o.id) WHERE p.organization_id=$1 AND p.store_id=$2 AND p.id=$3 FOR UPDATE OF o`, org, shop, d.Payment).Scan(&orderID)
			if err != nil {
				return "", err
			}
		}
	}
	if !m.Can(action, access.Target{BranchID: d.Branch}) {
		return "", ErrDenied
	}
	// Generic manual journal endpoints cannot attest a provider refund or
	// reverse it. An operator must reconcile the original provider evidence.
	if d.Register == Click && (!remote || d.Kind != "refund") {
		return "", ErrMethod
	}
	// Return runs outside the HTTP moneyAction wrapper. Bind the verified
	// operator explicitly before the provider evidence trigger fires.
	if remote {
		if err := tenant.Actor(ctx, t, r.Actor); err != nil {
			return "", err
		}
	}
	var id string
	var same bool
	err = t.QueryRow(ctx, `SELECT id,actor_id=$4 AND reason=$5 AND amount_minor=$6 AND branch_id=$7 AND register=$8 AND currency=$9
 AND coalesce(payment_id::text,'')=$10 AND coalesce(reverse_id::text,'')=$11
 FROM tezroq.disbursements WHERE organization_id=$1 AND store_id=$2 AND kind=$3 AND source=$12`,
		org, shop, d.Kind, r.Actor, d.Reason, d.Minor, d.Branch, d.Register, d.Currency, d.Payment, d.Original, d.Source).Scan(&id, &same)
	if err == nil {
		if !same || mode == cancelRefund {
			return "", ErrConflict
		}
		return id, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	if d.Kind == "refund" {
		// A matching immutable disbursement consumes the hold permanently.
		var active, cancelled, provider bool
		err = t.QueryRow(ctx, `SELECT id,actor_id=$4 AND payment_id=$5 AND amount_minor=$6 AND reason=$7,(provider_hold OR created_at+interval '15 minutes'>clock_timestamp()),cancelled_at IS NOT NULL,provider_hold
 FROM tezroq.refund_holds WHERE organization_id=$1 AND store_id=$2 AND source=$3`, org, shop, d.Source, r.Actor, d.Payment, d.Minor, d.Reason).Scan(&id, &same, &active, &cancelled, &provider)
		if err == nil {
			if !same || provider != remote {
				return "", ErrConflict
			}
			if mode == cancelRefund {
				if !cancelled {
					_, err = t.Exec(ctx, `UPDATE tezroq.refund_holds SET cancelled_at=clock_timestamp() WHERE organization_id=$1 AND store_id=$2 AND source=$3`, org, shop, d.Source)
				}
				return id, err
			}
			if !active || cancelled {
				return "", ErrConflict
			}
			if mode == holdRefund {
				return id, nil
			}
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		} else if mode == confirmRefund || mode == cancelRefund {
			return "", ErrConflict
		}
		var used int64
		err = t.QueryRow(ctx, `SELECT (SELECT coalesce(sum(h.amount_minor),0) FROM tezroq.refund_holds h
 WHERE h.organization_id=$1 AND h.store_id=$2 AND h.payment_id=$3 AND h.source<>$4 AND h.cancelled_at IS NULL AND (h.provider_hold OR h.created_at+interval '15 minutes'>clock_timestamp())
 AND NOT EXISTS (SELECT FROM tezroq.disbursements d WHERE d.organization_id=$1 AND d.store_id=$2 AND d.kind='refund' AND d.source=h.source AND d.payment_id=h.payment_id))
 + coalesce(sum(CASE WHEN kind='refund' THEN amount_minor ELSE -amount_minor END),0)
 FROM tezroq.disbursements WHERE organization_id=$1 AND store_id=$2 AND payment_id=$3`, org, shop, d.Payment, d.Source).Scan(&used)
		if err != nil {
			return "", err
		}
		if d.Minor > available-used {
			return "", ErrConflict
		}
		// A physical sale can only be refunded against approved, frozen
		// return value. The locked order serializes refunds across receipts.
		// Legacy and pre-handover corrective refunds retain their existing rules.
		f, err := load(ctx, t, org, shop, orderID)
		if err != nil {
			return "", err
		}
		var physical bool
		if err = t.QueryRow(ctx, `SELECT EXISTS(SELECT FROM tezroq.pickup_fulfillments WHERE organization_id=$1 AND store_id=$2 AND order_id=$3 AND handed_at IS NOT NULL) OR EXISTS(SELECT FROM tezroq.courier_fulfillments WHERE organization_id=$1 AND store_id=$2 AND order_id=$3 AND delivered_at IS NOT NULL)`, org, shop, orderID).Scan(&physical); err != nil {
			return "", err
		}
		if f.Order == "cancelled" || f.Returned > 0 || physical || f.Received > f.Total {
			var held int64
			err = t.QueryRow(ctx, `SELECT coalesce(sum(h.amount_minor),0)::bigint FROM tezroq.refund_holds h JOIN tezroq.payments p ON (p.organization_id,p.store_id,p.id)=(h.organization_id,h.store_id,h.payment_id)
 WHERE h.organization_id=$1 AND h.store_id=$2 AND p.order_id=$3 AND h.source<>$4 AND h.cancelled_at IS NULL AND (h.provider_hold OR h.created_at+interval '15 minutes'>clock_timestamp())
 AND NOT EXISTS(SELECT FROM tezroq.disbursements d WHERE d.organization_id=$1 AND d.store_id=$2 AND d.kind='refund' AND d.source=h.source AND d.payment_id=h.payment_id)`, org, shop, orderID, d.Source).Scan(&held)
			if err != nil {
				return "", err
			}
			if d.Minor > f.Received-f.Refunded-f.payable()-held {
				return "", ErrConflict
			}
		}
		if mode == holdRefund {
			err = t.QueryRow(ctx, `INSERT INTO tezroq.refund_holds(organization_id,store_id,source,actor_id,payment_id,amount_minor,reason,provider_hold)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`, org, shop, d.Source, r.Actor, d.Payment, d.Minor, d.Reason, remote).Scan(&id)
			if errors.Is(err, pgx.ErrNoRows) {
				return "", ErrConflict
			}
			return id, err
		}
	}
	err = t.QueryRow(ctx, `INSERT INTO tezroq.disbursements
 (organization_id,store_id,kind,actor_id,reason,amount_minor,branch_id,register,currency,payment_id,reverse_id,source,account)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,nullif($10,'')::uuid,nullif($11,'')::uuid,$12,$13)
 ON CONFLICT DO NOTHING RETURNING id`, org, shop, d.Kind, r.Actor, d.Reason, d.Minor, d.Branch, d.Register, d.Currency, d.Payment, d.Original, d.Source, account).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrConflict
	}
	if err == nil && orderID != "" {
		if d.Kind == "refund" {
			err = orders.ResolveRefundReview(ctx, t, org, shop, orderID)
		}
		if d.Kind == "reversal" {
			err = orders.RequireStockReview(ctx, t, org, shop, orderID)
		}
	}
	return id, err
}
