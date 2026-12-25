-- The facts that decide the next steps of orders. A line is ready stock if the
-- order holds its variant in the stock. An accepted quote or a calendar slot is
-- work to order.
-- name: ListOrderProgress :many
SELECT o.id::text AS order_id,o.branch_id::text AS branch_id,o.status,o.total,o.required_advance,coalesce(o.payment_method,'')::text AS payment_method,
 (coalesce(o.source,'')<>'quote'
 AND NOT EXISTS(SELECT FROM tezroq.reservations r WHERE (r.organization_id,r.store_id,r.id)=(o.organization_id,o.store_id,o.reservation_id) AND r.slot_id IS NOT NULL)
 AND EXISTS(SELECT FROM tezroq.order_items i WHERE (i.organization_id,i.store_id,i.order_id)=(o.organization_id,o.store_id,o.id))
 AND NOT EXISTS(SELECT FROM tezroq.order_items i WHERE (i.organization_id,i.store_id,i.order_id)=(o.organization_id,o.store_id,o.id)
 AND NOT EXISTS(SELECT FROM tezroq.reservation_items l JOIN tezroq.stock_movements m ON (m.organization_id,m.store_id,m.id)=(l.organization_id,l.store_id,l.movement_id)
 WHERE (l.organization_id,l.store_id,l.reservation_id)=(o.organization_id,o.store_id,o.reservation_id) AND m.variant_id=i.variant_id)))::bool AS ready_stock,
 (p.order_id IS NOT NULL)::bool AS pickup,p.handed_at,p.cancelled_at AS pickup_cancelled_at,
 coalesce(f.status,'')::text AS courier_status,f.delivered_at,
 EXISTS(SELECT FROM tezroq.external_courier_requests x WHERE (x.organization_id,x.store_id,x.order_id)=(o.organization_id,o.store_id,o.id) AND x.status IN ('uncertain','booked'))::bool AS external_courier,
 coalesce(t.status,'')::text AS production_status
FROM tezroq.orders o
LEFT JOIN tezroq.pickup_fulfillments p ON (p.organization_id,p.store_id,p.order_id)=(o.organization_id,o.store_id,o.id)
LEFT JOIN tezroq.courier_fulfillments f ON (f.organization_id,f.store_id,f.order_id)=(o.organization_id,o.store_id,o.id)
LEFT JOIN tezroq.production_tasks t ON (t.organization_id,t.store_id,t.order_id)=(o.organization_id,o.store_id,o.id)
WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.id=ANY(@ids::uuid[]) AND o.branch_id IS NOT NULL;
