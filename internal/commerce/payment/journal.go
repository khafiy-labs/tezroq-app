package payment

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Disbursement records a confirmed money movement. Expense needs a branch,
// register and currency. Refund inherits them from Payment. Reversal takes
// only Original, Source and Reason and always offsets the whole entry.
type Disbursement struct {
	Kind, Source, Reason, Branch, Register, Currency, Payment, Original string
	Minor                                                               int64
}

func (r Recorder) Post(ctx context.Context, t pgx.Tx, d Disbursement) (string, error) {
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
	switch d.Kind {
	case "expense":
		if d.Payment != "" || d.Original != "" || d.Minor <= 0 || d.Currency != "UZS" || (d.Register != "cash" && d.Register != "bank") {
			return "", ErrInvalid
		}
	case "refund":
		if d.Payment == "" || d.Original != "" || d.Minor <= 0 {
			return "", ErrInvalid
		}
		err = t.QueryRow(ctx, `SELECT o.branch_id,p.method,p.currency,p.amount_minor,
 CASE WHEN o.status='completed' THEN 'returns' ELSE 'advance' END
 FROM tezroq.payments p JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.id)=(p.organization_id,p.store_id,p.order_id)
 WHERE p.organization_id=$1 AND p.store_id=$2 AND p.id=$3 FOR UPDATE OF o`, org, shop, d.Payment).Scan(&d.Branch, &d.Register, &d.Currency, &available, &account)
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
	}
	if !m.Can(action, access.Target{BranchID: d.Branch}) {
		return "", ErrDenied
	}
	var id string
	var same bool
	err = t.QueryRow(ctx, `SELECT id,actor_id=$4 AND reason=$5 AND amount_minor=$6 AND branch_id=$7 AND register=$8 AND currency=$9
 AND coalesce(payment_id::text,'')=$10 AND coalesce(reverse_id::text,'')=$11
 FROM tezroq.disbursements WHERE organization_id=$1 AND store_id=$2 AND kind=$3 AND source=$12`,
		org, shop, d.Kind, r.Actor, d.Reason, d.Minor, d.Branch, d.Register, d.Currency, d.Payment, d.Original, d.Source).Scan(&id, &same)
	if err == nil {
		if !same {
			return "", ErrConflict
		}
		return id, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	if d.Kind == "refund" {
		var used int64
		err = t.QueryRow(ctx, `SELECT coalesce(sum(CASE WHEN kind='refund' THEN amount_minor ELSE -amount_minor END),0)
 FROM tezroq.disbursements WHERE organization_id=$1 AND store_id=$2 AND payment_id=$3`, org, shop, d.Payment).Scan(&used)
		if err != nil {
			return "", err
		}
		if d.Minor > available-used {
			return "", ErrConflict
		}
	}
	err = t.QueryRow(ctx, `INSERT INTO tezroq.disbursements
 (organization_id,store_id,kind,actor_id,reason,amount_minor,branch_id,register,currency,payment_id,reverse_id,source,account)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,nullif($10,'')::uuid,nullif($11,'')::uuid,$12,$13)
 ON CONFLICT DO NOTHING RETURNING id`, org, shop, d.Kind, r.Actor, d.Reason, d.Minor, d.Branch, d.Register, d.Currency, d.Payment, d.Original, d.Source, account).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrConflict
	}
	return id, err
}
