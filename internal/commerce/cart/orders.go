package cart

import (
	"cmp"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/modules/quote"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
)

var orderStatuses = []string{"pending", "confirmed", "processing", "ready", "completed", "cancelled"}

// pageSize returns the limit of a list. It reports false for a value that is not
// from 1 to 100.
func pageSize(q url.Values) (int, bool) {
	if !q.Has("limit") {
		return 25, true
	}
	n, err := strconv.Atoi(q.Get("limit"))
	return n, err == nil && n >= 1 && n <= 100
}

// orderList returns the visible orders, newest first. The first page also
// counts the orders of each status, so that a client can label its filter.
func (s Service) orderList(r *http.Request, t pgx.Tx, m access.Member) (any, error) {
	ctx, q := r.Context(), r.URL.Query()
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	limit, ok := pageSize(q)
	if !ok {
		return nil, ErrScope
	}
	var cursor pgtype.UUID
	if raw := q.Get("cursor"); raw != "" && cursor.Scan(raw) != nil {
		return nil, ErrScope
	}
	status := q.Get("status")
	text, number := orders.Search(strings.TrimSpace(q.Get("q")))
	if status != "" && !slices.Contains(orderStatuses, status) || len(text) > 200 {
		return nil, ErrScope
	}
	if phone, err := customer.NormalizePhone(text); err == nil {
		text = phone
	}
	var branches []string // Nil means every branch.
	assignee := ""
	switch m.Permissions[access.OrderRead] {
	case access.ScopeStore:
	case access.ScopeBranch:
		if branches = m.BranchList(); branches == nil {
			branches = []string{}
		}
	case access.ScopeAssigned:
		assignee = m.UserID
	default:
		return nil, ErrForbidden
	}
	db := dbsql.New(t)
	list := dbsql.ListOrdersParams{Customers: m.Allows(access.CustomerRead), OrganizationID: org, StoreID: shop, Branches: branches, Assignee: assignee, Search: text, Number: number,
		Status: status, PageSize: int32(limit + 1)}
	if cursor.Valid {
		after := cursor.String()
		list.Cursor = &after
	}
	rows, err := db.ListOrders(ctx, list)
	if err != nil {
		return nil, err
	}
	var next any
	if len(rows) > limit {
		rows = rows[:limit]
		next = rows[limit-1].OrderID
	}
	ids := make([]string, len(rows))
	for i, row := range rows {
		ids[i] = row.OrderID
	}
	payments, err := payment.Summaries(ctx, t, org, shop, ids)
	if err != nil {
		return nil, err
	}
	states, err := s.orderProgress(ctx, t, ids, payments)
	if err != nil {
		return nil, err
	}
	type item struct {
		dbsql.ListOrdersRow
		CustomerName  *string `json:"customer_name"`
		RecipientName string  `json:"recipient_name,omitempty"`
		// These two fields hide the raw columns of the row.
		Contact        *string    `json:"contact,omitempty"`
		RecipientPhone *string    `json:"recipient_phone,omitempty"`
		Payment        any        `json:"payment"`
		HandedOverAt   *time.Time `json:"handed_over_at"`
		NextActions    []string   `json:"next_actions"`
		PaymentAction  *string    `json:"payment_action"`
	}
	items := make([]item, len(rows))
	for i, row := range rows {
		state := states[row.OrderID]
		items[i] = item{ListOrdersRow: row, Payment: payments[row.OrderID], HandedOverAt: state.handedAt, NextActions: state.next(m), PaymentAction: state.payment(m, payments[row.OrderID])}
		if list.Customers {
			people := customer.PeopleOf(row.Contact, row.RecipientName, row.RecipientPhone)
			// The name that the buyer typed comes before the profile name.
			name := cmp.Or(people.Orderer.Name, row.CustomerName, row.Contact)
			items[i].CustomerName = &name
			if people.Other {
				items[i].RecipientName = cmp.Or(people.Recipient.Name, people.Recipient.Phone)
			}
		}
	}
	out := result{"orders": items, "next_cursor": next}
	if !cursor.Valid {
		out["counts"], err = orderCounts(ctx, db, dbsql.CountOrdersParams{OrganizationID: org, StoreID: shop, Branches: branches, Assignee: assignee, Search: text, Number: number, Customers: list.Customers})
	}
	return out, err
}

func orderCounts(ctx context.Context, db *dbsql.Queries, visible dbsql.CountOrdersParams) (map[string]int64, error) {
	rows, err := db.CountOrders(ctx, visible)
	if err != nil {
		return nil, err
	}
	counts := map[string]int64{}
	for _, status := range orderStatuses {
		counts[status] = 0
	}
	for _, row := range rows {
		counts[row.Status] = row.Count
	}
	return counts, nil
}

// orderDetails adds the lines, the status history and the receipts of an order
// that the member may read.
func (s Service) orderDetails(ctx context.Context, t pgx.Tx, m access.Member, id string, item result) error {
	more, err := dbsql.New(t).GetOrderDetails(ctx, dbsql.GetOrderDetailsParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID, ID: id})
	if err != nil {
		return err
	}
	var lines []any
	if err := json.Unmarshal(more.Lines, &lines); err != nil {
		return err
	}
	item["created_at"], item["delivery"], item["history"], item["receipts"], item["lines"] = more.CreatedAt, more.Delivery, more.History, more.Receipts, lines
	item["hold_expires_at"], item["current_hold_expires_at"], item["hold_time_zone"] = more.HoldExpiresAt, more.CurrentHoldExpiresAt, more.HoldTimeZone
	pickup, err := pickupView(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, id)
	if err != nil {
		return err
	}
	item["pickup"] = pickup
	work, err := quote.TermsForOrder(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, id)
	if err != nil {
		return err
	}
	if work != nil {
		item["work"] = work
	}
	production, err := quote.ProductionForOrder(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, id)
	if err != nil {
		return err
	}
	if production != nil {
		item["production"] = production
	}
	returns, err := dbsql.New(t).ListOrderReturns(ctx, dbsql.ListOrderReturnsParams{OrganizationID: s.Scope.OrganizationID, StoreID: s.Scope.StoreID, OrderID: id})
	if err != nil {
		return err
	}
	item["returns"] = returns
	item["can_receive_returns"] = m.Allows(access.InventoryAdjust)
	if m.Allows(access.CustomerRead) {
		item["customer_id"], item["customer_name"] = more.CustomerID, more.CustomerName
	}
	return nil
}

// signLines runs after the reads because the signature can contact the object store.
func signLines(item result, sign func(media string) string) {
	lines, _ := item["lines"].([]any)
	for _, line := range lines {
		if row, ok := line.(map[string]any); ok {
			media, _ := row["media_id"].(string)
			row["image_url"] = sign(media)
			delete(row, "media_id")
		}
	}
}
