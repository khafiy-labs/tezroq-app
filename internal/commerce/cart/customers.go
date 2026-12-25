package cart

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/location"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
)

var customerRoutes = []string{
	"GET customers", "GET customers/export", "GET customers/{id}", "GET customers/{id}/orders",
	"POST customers/{id}/merge", "POST customers/{id}/consent", "DELETE customers/{id}/profile",
	"GET deliveries", "GET deliveries/{id}/contact",
}

// firstPage comes before every random UUID.
const firstPage = "00000000-0000-0000-0000-000000000000"

// lockSaved waits for a checkout of the buyer, which could save the data again.
func lockSaved(ctx context.Context, t pgx.Tx, org, shop, id string) error {
	telegram, err := dbsql.New(t).GetBuyerTelegram(ctx, dbsql.GetBuyerTelegramParams{OrganizationID: org, StoreID: shop, CustomerID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrConflict
	}
	if err != nil {
		return err
	}
	return lockBuyer(ctx, t, org, telegram)
}

func (s Service) customerHTTP(r *http.Request, t pgx.Tx, m access.Member, path, id string, decode func(any) bool) (any, error) {
	ctx := r.Context()
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	q, db := r.URL.Query(), dbsql.New(t)
	cursor := q.Get("cursor")
	if cursor == "" {
		cursor = firstPage
	}
	limit, sized := pageSize(q)
	size := int32(limit + 1)
	if strings.HasPrefix(path, "deliveries") {
		if !m.Allows(access.DeliveryRead) {
			return nil, ErrForbidden
		}
		if id != "" {
			contact, err := s.AssignedContact(ctx, t, m.UserID, id)
			if err != nil {
				return nil, err
			}
			out := result{"phone": contact.Phone, "address": contact.Address, "name": contact.Name, "location": location.Show(contact.Location, true)}
			v, err := getCourierTask(ctx, t, org, shop, id)
			if err != nil {
				return nil, err
			}
			if v != nil {
				if v.Assignee != m.UserID || v.Status == "cancelled" || v.Status == "returned" {
					return nil, pgx.ErrNoRows
				}
				o, err := db.GetOrder(ctx, dbsql.GetOrderParams{OrganizationID: org, StoreID: shop, ID: id})
				if err != nil {
					return nil, err
				}
				out["courier"], out["version"] = v, o.Version
				if v.Status != "assigned" && v.Status != "on_road" {
					delete(out, "phone")
					delete(out, "address")
					delete(out, "name")
					delete(out, "location")
				}
				if v.CashAuthorized && (v.Status == "assigned" || v.Status == "on_road" || v.Status == "delivered") {
					summary, err := payment.OrderSummary(ctx, t, org, shop, id)
					if err != nil {
						return nil, err
					}
					out["cash_due_minor"] = strconv.FormatInt(summary.Remaining, 10)
					out["currency"] = o.Currency
				}
			}
			return out, nil
		}
		all := q.Get("all") == "true"
		if all && (m.Permissions[access.DeliveryRead] == access.ScopeAssigned || !m.Allows(access.CustomerRead)) {
			return nil, ErrForbidden
		}
		if !sized {
			return nil, ErrScope
		}
		rows, err := db.ListDeliveries(ctx, dbsql.ListDeliveriesParams{UserID: m.UserID, OrganizationID: org, StoreID: shop, Cursor: cursor, Everyone: all, Branches: m.BranchList(), PageSize: size})
		type delivery struct {
			dbsql.ListDeliveriesRow
			// These two fields hide the raw columns of the row.
			Contact        *string `json:"contact,omitempty"`
			RecipientPhone *string `json:"recipient_phone,omitempty"`
		}
		items := make([]delivery, len(rows))
		for i, row := range rows {
			// The row has no contact when the courier task is over.
			if row.Contact != "" {
				row.Name = customer.PeopleOf(row.Contact, row.Name, row.RecipientPhone).Recipient.Name
			}
			items[i] = delivery{ListDeliveriesRow: row}
		}
		return page(items, limit, func(row delivery) string { return row.ID }), err
	}
	if !m.Can(access.CustomerRead, access.Target{}) || (r.Method != "GET" || path == "customers/export") && m.Role != "owner" {
		return nil, ErrForbidden
	}
	visible := func(key string) error {
		found, err := db.IsStoreCustomer(ctx, dbsql.IsStoreCustomerParams{OrganizationID: org, ID: key, StoreID: shop})
		if err == nil && !found {
			err = pgx.ErrNoRows
		}
		return err
	}
	if id != "" {
		if err := visible(id); err != nil {
			return nil, err
		}
	}
	switch path {
	case "customers/{id}/merge":
		var b struct {
			From string `json:"from_id"`
		}
		if !decode(&b) || b.From == "" || b.From == id {
			return nil, ErrScope
		}
		if err := visible(b.From); err != nil {
			return nil, err
		}
		n, err := customer.MergeHistory(ctx, t, m.UserID, org, shop, middleware.GetReqID(ctx), b.From, id)
		return result{"moved": n}, err
	case "customers/{id}/consent":
		var b struct{ Granted *bool }
		if !decode(&b) || b.Granted == nil {
			return nil, ErrScope
		}
		err := customer.Consent(ctx, t, org, id, "marketing", *b.Granted)
		return created{"granted": *b.Granted}, err
	case "customers/{id}/profile":
		// Only a buyer from Telegram has saved checkout data.
		if err := lockSaved(ctx, t, org, shop, id); err != nil {
			return nil, err
		}
		return result{"saved": false}, customer.Forget(ctx, t, org, id)
	case "customers/{id}":
		return db.GetCustomer(ctx, dbsql.GetCustomerParams{StoreID: shop, OrganizationID: org, ID: id})
	case "customers/{id}/orders":
		if !m.Allows(access.OrderRead) {
			return nil, ErrForbidden
		}
		if !sized {
			return nil, ErrScope
		}
		rows, err := db.ListCustomerOrders(ctx, dbsql.ListCustomerOrdersParams{OrganizationID: org, StoreID: shop, CustomerID: id, Cursor: cursor, Branches: m.BranchList(), PageSize: size})
		return page(rows, limit, func(row dbsql.ListCustomerOrdersRow) string { return row.ID }), err
	case "customers/export":
		if !sized {
			return nil, ErrScope
		}
		rows, err := db.ListMarketingCustomers(ctx, dbsql.ListMarketingCustomersParams{OrganizationID: org, Cursor: cursor, StoreID: shop, PageSize: size})
		return page(rows, limit, func(row dbsql.ListMarketingCustomersRow) string { return row.ID }), err
	default:
		if !sized {
			return nil, ErrScope
		}
		search := strings.TrimSpace(q.Get("q"))
		if phone, err := customer.NormalizePhone(search); err == nil {
			search = phone
		}
		rows, err := db.ListCustomers(ctx, dbsql.ListCustomersParams{StoreID: shop, OrganizationID: org, Cursor: cursor, Search: search, PageSize: size})
		return page(rows, limit, func(row dbsql.ListCustomersRow) string { return row.ID }), err
	}
}

// page cuts the extra row that shows that a next page exists.
func page[T any](rows []T, limit int, id func(T) string) result {
	var next any
	if len(rows) > limit {
		rows = rows[:limit]
		next = id(rows[limit-1])
	}
	return result{"items": rows, "next_cursor": next}
}
