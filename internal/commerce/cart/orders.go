package cart

import (
	"context"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
)

// visibleOrders keeps the orders that the member and the search permit. The
// subqueries run only when the request needs them.
const visibleOrders = ` o.organization_id=$1 AND o.store_id=$2 AND o.branch_id IS NOT NULL
 AND ($4::uuid[] IS NULL OR o.branch_id=ANY($4))
 AND ($5='' OR (SELECT h.assignee::text FROM tezroq.order_history h
 WHERE (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) ORDER BY h.version DESC LIMIT 1)=$5)
 AND ($6='' OR ($6 LIKE '#_%' OR length($6)>=6) AND strpos(o.id::text,lower(ltrim($6,'#')))>0
 OR $3 AND (strpos(lower(o.recipient_name),lower($6))>0 OR strpos(o.contact,$6)>0 OR strpos(o.recipient_phone,$6)>0
 OR EXISTS (SELECT FROM tezroq.customer_orders l JOIN tezroq.customers c ON (c.organization_id,c.id)=(l.organization_id,l.customer_id)
 WHERE (l.organization_id,l.store_id,l.order_id)=(o.organization_id,o.store_id,o.id) AND strpos(lower(c.display_name),lower($6))>0)))`

// OrderListSQL picks one page first, so that only its rows read the lines and
// the customer. The arguments are the organization, the store, the permission
// to see customers, the branches, the assignee, the search, the status, the
// cursor and the limit.
const OrderListSQL = `WITH page AS MATERIALIZED (
 SELECT o.id,made.created_at FROM tezroq.orders o
 JOIN tezroq.order_history made ON (made.organization_id,made.store_id,made.order_id,made.version)=(o.organization_id,o.store_id,o.id,1)
 WHERE` + visibleOrders + ` AND ($7='' OR o.status=$7) AND ($8::uuid IS NULL OR (made.created_at,o.id)<(
 SELECT x.created_at,x.order_id FROM tezroq.order_history x WHERE x.organization_id=$1 AND x.store_id=$2 AND x.order_id=$8 AND x.version=1))
 ORDER BY made.created_at DESC,o.id DESC LIMIT $9
)
SELECT o.id::text AS order_id,o.status,o.currency,o.total::text AS total_minor,o.delivery_minor::text AS delivery_minor,
 (SELECT max(h.version) FROM tezroq.order_history h WHERE (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id)) AS version,
 page.created_at,o.recipient_phone IS NOT NULL AS delivery,
 CASE WHEN $3 THEN coalesce(nullif(c.display_name,''),nullif(o.recipient_name,''),nullif(o.contact,'')) END AS customer_name,
 items.name AS item_name,items.count AS item_count
 FROM page JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.id)=($1,$2,page.id)
 LEFT JOIN tezroq.customer_orders l ON (l.organization_id,l.store_id,l.order_id)=(o.organization_id,o.store_id,o.id)
 LEFT JOIN tezroq.customers c ON (c.organization_id,c.id)=(l.organization_id,l.customer_id)
 LEFT JOIN LATERAL (SELECT (array_agg(i.name ORDER BY i.line_no))[1] AS name,count(*) AS count FROM tezroq.order_items i
 WHERE (i.organization_id,i.store_id,i.order_id)=(o.organization_id,o.store_id,o.id)) items ON true
 ORDER BY page.created_at DESC,o.id DESC`

var orderStatuses = []string{"pending", "confirmed", "processing", "ready", "completed", "cancelled"}

// orderList returns the visible orders, newest first. The first page also
// counts the orders of each status, so that a client can label its filter.
func (s Service) orderList(r *http.Request, t pgx.Tx, m access.Member) (any, error) {
	ctx, q := r.Context(), r.URL.Query()
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	limit := 25
	if q.Has("limit") {
		n, err := strconv.Atoi(q.Get("limit"))
		if err != nil || n < 1 || n > 100 {
			return nil, ErrScope
		}
		limit = n
	}
	var cursor pgtype.UUID
	if raw := q.Get("cursor"); raw != "" && cursor.Scan(raw) != nil {
		return nil, ErrScope
	}
	status, text := q.Get("status"), strings.TrimSpace(q.Get("q"))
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
	args := []any{org, shop, m.Allows(access.CustomerRead), branches, assignee, text}
	rows, err := t.Query(ctx, OrderListSQL, append(slices.Clone(args), status, cursor, limit+1)...)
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
		next = items[limit-1]["order_id"]
	}
	ids := make([]string, len(items))
	for i, item := range items {
		ids[i] = item["order_id"].(string)
	}
	payments, err := payment.Summaries(ctx, t, org, shop, ids)
	if err != nil {
		return nil, err
	}
	for i, id := range ids {
		items[i]["payment"] = payments[id]
	}
	out := result{"orders": items, "next_cursor": next}
	if !cursor.Valid {
		out["counts"], err = orderCounts(ctx, t, args)
	}
	return out, err
}

func orderCounts(ctx context.Context, t pgx.Tx, args []any) (map[string]int, error) {
	rows, err := t.Query(ctx, "SELECT o.status,count(*)::int FROM tezroq.orders o WHERE"+visibleOrders+" GROUP BY o.status", args...)
	if err != nil {
		return nil, err
	}
	counts := map[string]int{}
	for _, status := range orderStatuses {
		counts[status] = 0
	}
	var status string
	var n int
	_, err = pgx.ForEachRow(rows, []any{&status, &n}, func() error {
		counts[status] = n
		return nil
	})
	return counts, err
}

// orderDetails adds the lines, the status history and the receipts of an order
// that the member may read.
func (s Service) orderDetails(ctx context.Context, t pgx.Tx, m access.Member, id string, item result) error {
	rows, err := t.Query(ctx, `SELECT (SELECT created_at FROM tezroq.order_history h WHERE (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) AND h.version=1) AS created_at,
 o.recipient_phone IS NOT NULL AS delivery,
 (SELECT json_agg(json_build_object('status',a.status,'at',a.created_at) ORDER BY a.version) FROM tezroq.order_history a
 WHERE (a.organization_id,a.store_id,a.order_id)=(o.organization_id,o.store_id,o.id) AND a.status IS DISTINCT FROM a.previous_status AND a.edit_key IS NULL) AS history,
 (SELECT coalesce(json_agg(json_build_object('method',p.method,'amount_minor',p.amount_minor::text,'at',p.created_at) ORDER BY p.created_at,p.id),'[]') FROM tezroq.payments p
 WHERE (p.organization_id,p.store_id,p.order_id)=(o.organization_id,o.store_id,o.id)) AS receipts,
 (SELECT coalesce(json_agg(json_build_object('name',i.name,'sku',i.sku,'quantity',i.quantity::text,'unit',i.unit,'unit_price',i.unit_price::text,
 'total_minor',(i.gross-i.discount)::text,'product_id',v.product_id,
 'options',ARRAY(SELECT c.value FROM unnest(i.combination) WITH ORDINALITY c(value,n) WHERE n%2=0 ORDER BY n),
 'media_id',(SELECT x.media_id FROM tezroq.product_media x WHERE (x.organization_id,x.store_id,x.product_id)=(v.organization_id,v.store_id,v.product_id) ORDER BY x.id LIMIT 1)) ORDER BY i.line_no),'[]')
 FROM tezroq.order_items i LEFT JOIN tezroq.variants v ON (v.organization_id,v.store_id,v.id)=(i.organization_id,i.store_id,i.variant_id)
 WHERE (i.organization_id,i.store_id,i.order_id)=(o.organization_id,o.store_id,o.id)) AS lines,
 l.customer_id::text AS customer_id,c.display_name AS customer_name
 FROM tezroq.orders o
 LEFT JOIN tezroq.customer_orders l ON (l.organization_id,l.store_id,l.order_id)=(o.organization_id,o.store_id,o.id)
 LEFT JOIN tezroq.customers c ON (c.organization_id,c.id)=(l.organization_id,l.customer_id)
 WHERE o.organization_id=$1 AND o.store_id=$2 AND o.id=$3`, s.Scope.OrganizationID, s.Scope.StoreID, id)
	if err != nil {
		return err
	}
	more, err := pgx.CollectExactlyOneRow(rows, pgx.RowToMap)
	if err != nil {
		return err
	}
	if !m.Allows(access.CustomerRead) {
		delete(more, "customer_id")
		delete(more, "customer_name")
	}
	for key, value := range more {
		item[key] = value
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
