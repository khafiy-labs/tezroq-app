package cart

import (
	"context"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events/outbox"
)

// eventOrder tells the open pages of the store to read the order again.
const eventOrder = "order.updated.v1"

func (s Service) publishChange(ctx context.Context, t pgx.Tx, order string) error {
	return outbox.Publish(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, eventOrder, order)
}

// progress is the state of an order together with its handover facts.
type progress struct {
	facts  OrderFacts
	status string
	// total is the sum to pay after the approved returns.
	total                                     int64
	pickup, handed, pickupCancelled, external bool
	// courier is the status of the internal courier task, or empty.
	courier string
}

// allows is the only rule for the next step of an order. TransitionOrder and the
// next_actions of the API use it, so a client never offers a refused step.
func (p progress) allows(to string) bool {
	switch to {
	case "handed_over":
		return p.pickup && p.status == "ready" && !p.handed && !p.pickupCancelled
	case "completed":
		if p.external || p.courier != "" && p.courier != "delivered" || p.pickup && (!p.handed || p.pickupCancelled) {
			return false
		}
	case "cancelled":
		if p.external || p.pickup && p.handed || p.courier != "" && !slices.Contains([]string{"assigned", "failed", "returning", "returned"}, p.courier) {
			return false
		}
	}
	return p.facts.permits(p.status, to, p.total)
}

// orderSteps has the preferred step first. An order of ready stock skips the
// preparation, but the seller can still select it.
var orderSteps = []string{"confirmed", "ready", "processing", "handed_over", "completed", "cancelled"}

// orderProgress is what a list and a page show about the progress of one order.
type orderProgress struct {
	branch     string
	production string
	readyStock bool
	handedAt   *time.Time
	state      progress
}

// next returns the steps that m can take now, the preferred one first. The stock
// or the calendar can still refuse a step when it runs.
func (p orderProgress) next(m access.Member) []string {
	out := []string{}
	if !m.Can(access.OrderUpdate, access.Target{BranchID: p.branch}) {
		return out
	}
	for _, step := range orderSteps {
		if p.state.allows(step) && (step != "ready" || p.production == "" || p.production == "ready") {
			out = append(out, step)
		}
	}
	return out
}

// settles reports whether the full payment completes the order without another
// step, because the buyer already has it.
func (p orderProgress) settles() bool {
	return p.handedAt != nil && p.state.paid().allows("completed")
}

// paid is the state after the full payment.
func (p progress) paid() progress {
	p.facts.Paid = p.total
	return p
}

// payment returns how m takes the money that the next step waits for: "record"
// opens the next step, and "complete" also completes the order. It is nil when
// another step comes first and when the order cannot get an ordinary receipt.
func (p orderProgress) payment(m access.Member, sum payment.Summary) *string {
	target := access.Target{BranchID: p.branch}
	if sum.Due <= 0 || sum.Status == payment.PendingReview || sum.ProviderPending || !m.Can(access.FinanceRecord, target) {
		return nil
	}
	opens := false
	for _, step := range orderSteps {
		if step == "cancelled" {
			continue
		}
		if p.state.allows(step) {
			return nil
		}
		opens = opens || p.state.paid().allows(step)
	}
	if !opens {
		return nil
	}
	action := "record"
	if p.settles() && m.Can(access.OrderUpdate, target) {
		action = "complete"
	}
	return &action
}

func (s Service) orderProgress(ctx context.Context, t pgx.Tx, ids []string, payments map[string]payment.Summary) (map[string]orderProgress, error) {
	rows, err := dbsql.New(t).ListOrderProgress(ctx, dbsql.ListOrderProgressParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID, IDs: ids})
	if err != nil {
		return nil, err
	}
	out := make(map[string]orderProgress, len(rows))
	for _, row := range rows {
		paid := payments[row.OrderID]
		p := orderProgress{branch: row.BranchID, production: row.ProductionStatus, readyStock: row.ReadyStock, handedAt: row.HandedAt}
		if p.handedAt == nil {
			p.handedAt = row.DeliveredAt
		}
		p.state = progress{
			facts: OrderFacts{Paid: paid.Paid, RequiredAdvance: confirmationAdvance(row.PaymentMethod, row.RequiredAdvance, row.Total),
				SlotAvailable: true, Quick: row.ReadyStock, Fulfillment: "picked_up"},
			status: row.Status, total: max(0, row.Total-paid.Returned),
			pickup: row.Pickup, handed: row.HandedAt != nil, pickupCancelled: row.PickupCancelledAt != nil,
			external: row.ExternalCourier, courier: row.CourierStatus,
		}
		out[row.OrderID] = p
	}
	return out, nil
}

// confirmationAdvance is the payment that an order needs before its confirmation.
// A transfer without a separate advance needs the full sum. A submitted but
// unreviewed image is not a payment.
func confirmationAdvance(method string, advance, total int64) int64 {
	if (method == "transfer" || method == "click") && advance == 0 {
		return total
	}
	return advance
}
