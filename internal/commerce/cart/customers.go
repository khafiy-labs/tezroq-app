package cart

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/location"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
)

var customerRoutes = []string{
	"GET customers", "GET customers/export", "GET customers/{id}", "GET customers/{id}/orders",
	"POST customers/{id}/merge", "POST customers/{id}/consent", "DELETE customers/{id}/profile",
	"GET deliveries", "GET deliveries/{id}/contact",
}

// Profiles are organization-wide. Only expose purchasers linked to this store.
const purchasers = ` FROM tezroq.customers c WHERE c.organization_id=$1 AND EXISTS
 (SELECT FROM tezroq.customer_orders h WHERE h.organization_id=c.organization_id AND h.store_id=$2 AND h.customer_id=c.id)`
const purchases = `(SELECT count(*) FROM tezroq.customer_orders h JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.id)=(h.organization_id,h.store_id,h.order_id)
 WHERE h.organization_id=c.organization_id AND h.store_id=$2 AND h.customer_id=c.id AND o.status<>'cancelled') AS orders_count,
 (SELECT max(h.created_at) FROM tezroq.customer_orders h WHERE h.organization_id=c.organization_id AND h.store_id=$2 AND h.customer_id=c.id) AS last_order_at`
const channels = `ARRAY(SELECT value FROM tezroq.customer_channels WHERE organization_id=c.organization_id AND customer_id=c.id ORDER BY kind,value)`
const marketing = `(SELECT granted FROM tezroq.consents WHERE organization_id=c.organization_id AND customer_id=c.id AND purpose='marketing' ORDER BY recorded_at DESC LIMIT 1)`

// card is the profile of a buyer from Telegram. It never contains the Telegram
// ID or the other people who receive the orders.
const card = `coalesce((SELECT json_agg(json_build_object('phone',value,'verified',verified_at IS NOT NULL) ORDER BY value) FROM tezroq.customer_channels
 WHERE organization_id=c.organization_id AND customer_id=c.id AND kind='phone'),'[]') AS phones,
 coalesce((SELECT json_agg(json_build_object('address',address,'zone',zone) ORDER BY used_at DESC,id) FROM tezroq.addresses
 WHERE organization_id=c.organization_id AND customer_id=c.id),'[]') AS addresses,
 (SELECT json_build_object('username',username) FROM tezroq.buyers WHERE organization_id=c.organization_id AND store_id=$2 AND customer_id=c.id) AS telegram,
 (EXISTS (SELECT FROM tezroq.buyers WHERE organization_id=c.organization_id AND store_id=$2 AND customer_id=c.id) AND ` + customer.Held + `) AS saved`

// lockSaved waits for a checkout of the buyer, which could save the data again.
func lockSaved(ctx context.Context, t pgx.Tx, org, shop, id string) error {
	var telegram string
	err := t.QueryRow(ctx, "SELECT telegram_id FROM tezroq.buyers WHERE organization_id=$1 AND store_id=$2 AND customer_id=$3", org, shop, id).Scan(&telegram)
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
	if strings.HasPrefix(path, "deliveries") {
		if !m.Allows(access.DeliveryRead) {
			return nil, ErrForbidden
		}
		if id != "" {
			contact, err := s.AssignedContact(ctx, t, m.UserID, id)
			return result{"phone": contact.Phone, "address": contact.Address, "name": contact.Name, "location": location.Show(contact.Location, true)}, err
		}
		all := r.URL.Query().Get("all") == "true"
		if all && (m.Permissions[access.DeliveryRead] == access.ScopeAssigned || !m.Allows(access.CustomerRead)) {
			return nil, ErrForbidden
		}
		return page(r, t, `SELECT o.id::text AS id,o.status,made.created_at,coalesce(h.address,'') AS address,coalesce(o.recipient_name,'') AS name,
 coalesce(nullif(u.name,''),u.email,'') AS courier,h.assignee IS NOT DISTINCT FROM $3::uuid AS mine FROM tezroq.orders o
 JOIN LATERAL (SELECT assignee,address FROM tezroq.order_history WHERE organization_id=$1 AND store_id=$2 AND order_id=o.id ORDER BY version DESC LIMIT 1) h ON true
 JOIN tezroq.order_history made ON (made.organization_id,made.store_id,made.order_id,made.version)=(o.organization_id,o.store_id,o.id,1)
 LEFT JOIN tezroq.users u ON u.id=h.assignee
 WHERE o.organization_id=$1 AND o.store_id=$2 AND o.recipient_phone IS NOT NULL AND o.status NOT IN ('completed','cancelled')
 AND ($5 OR h.assignee=$3) AND ($4::uuid[] IS NULL OR o.branch_id=ANY($4))`, "o.id", org, shop, m.UserID, m.BranchList(), all)
	}
	if !m.Can(access.CustomerRead, access.Target{}) || (r.Method != "GET" || path == "customers/export") && m.Role != "owner" {
		return nil, ErrForbidden
	}
	visible := func(key string) error {
		var found bool
		return t.QueryRow(ctx, "SELECT true"+purchasers+" AND c.id=$3", org, shop, key).Scan(&found)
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
		rows, err := t.Query(ctx, "SELECT c.id::text AS id,c.display_name,c.source,c.tags,"+channels+" AS contacts,coalesce("+marketing+",false) AS marketing,"+card+purchasers+" AND c.id=$3", org, shop, id)
		if err != nil {
			return nil, err
		}
		return pgx.CollectExactlyOneRow(rows, pgx.RowToMap)
	case "customers/{id}/orders":
		if !m.Allows(access.OrderRead) {
			return nil, ErrForbidden
		}
		return page(r, t, `SELECT o.id::text AS id,o.status,o.currency,o.total::text AS amount_minor,h.created_at FROM tezroq.customer_orders h
 JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.id)=(h.organization_id,h.store_id,h.order_id)
 WHERE h.organization_id=$1 AND h.store_id=$2 AND h.customer_id=$3 AND ($4::uuid[] IS NULL OR o.branch_id=ANY($4))`, "o.id", org, shop, id, m.BranchList())
	case "customers/export":
		return page(r, t, "SELECT c.id::text AS id,"+channels+" AS contacts"+purchasers+" AND "+marketing, "c.id", org, shop)
	default:
		q := strings.TrimSpace(r.URL.Query().Get("q"))
		if phone, err := customer.NormalizePhone(q); err == nil {
			q = phone
		}
		return page(r, t, "SELECT c.id::text AS id,c.display_name,"+purchases+purchasers+` AND (strpos(lower(c.display_name),lower($3))>0 OR EXISTS
 (SELECT FROM tezroq.customer_channels WHERE organization_id=c.organization_id AND customer_id=c.id AND value=$3))`, "c.id", org, shop, q)
	}
}

func page(r *http.Request, t pgx.Tx, sql, key string, args ...any) (any, error) {
	q := r.URL.Query()
	limit := 25
	if q.Has("limit") {
		n, err := strconv.Atoi(q.Get("limit"))
		if err != nil || n < 1 || n > 100 {
			return nil, ErrScope
		}
		limit = n
	}
	if cursor := q.Get("cursor"); cursor != "" {
		args = append(args, cursor)
		sql += " AND " + key + ">$" + strconv.Itoa(len(args))
	}
	rows, err := t.Query(r.Context(), sql+" ORDER BY "+key+" LIMIT "+strconv.Itoa(limit+1), args...)
	if err != nil {
		return nil, err
	}
	items, err := pgx.CollectRows(rows, pgx.RowToMap)
	if err != nil {
		return nil, err
	}
	var next any
	if len(items) > limit {
		items = items[:limit]
		next = items[limit-1]["id"]
	}
	return result{"items": items, "next_cursor": next}, nil
}
