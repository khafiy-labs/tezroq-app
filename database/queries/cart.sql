-- name: FindOrderByKey :one
SELECT id::text,request_hash FROM tezroq.orders
WHERE organization_id= @organization_id AND store_id= @store_id AND actor_id= @actor_id AND request_key= @request_key;

-- name: GetCheckoutStore :one
SELECT s.currency,s.delivery_rates,(s.delivery_rates<>'{}')::bool AS delivers,
 coalesce(v.version,0)::bigint AS settings_version,
 coalesce(v.layers->'storefront'->>'pickup_address','')::text AS pickup_address,coalesce(v.layers->'storefront'->>'pickup_hours','')::text AS pickup_hours
FROM tezroq.stores s LEFT JOIN LATERAL (
 SELECT l.version,l.layers FROM tezroq.settings_versions l WHERE l.organization_id=s.organization_id AND l.store_id=s.id ORDER BY l.version DESC LIMIT 1
) v ON true WHERE s.organization_id= @organization_id AND s.id= @id;

-- name: LockCart :one
SELECT lines,version FROM tezroq.carts WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id FOR UPDATE;

-- name: CreateCart :one
INSERT INTO tezroq.carts(organization_id,store_id,owner_id,shared,lines)
VALUES (@organization_id,@store_id,@owner_id,@shared,@lines) RETURNING id::text;

-- name: UpdateCart :exec
UPDATE tezroq.carts SET lines= @lines,version=version+1 WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id;

-- Locks the published variants with their current prices.
-- name: LockPrices :many
SELECT v.id::text AS id,p.unit,v.price_minor::bigint AS price_minor,v.extras
FROM tezroq.variants v JOIN tezroq.products p ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id)
WHERE v.organization_id= @organization_id AND v.store_id= @store_id AND v.id=ANY(@ids::uuid[]) AND v.price_minor>0 AND v.active AND p.status='published'
ORDER BY v.id FOR SHARE OF v,p;

-- name: AddOrderItems :execrows
INSERT INTO tezroq.order_items(organization_id,store_id,order_id,line_no,variant_id,name,sku,combination,cost_minor,unit,quantity,selected_fields,unit_price,gross,discount)
SELECT v.organization_id,v.store_id,@order_id::uuid,x.n,v.id,p.name,v.sku,v.combination,p.cost_minor,x.unit,x.quantity,coalesce(x.extras,'{}'),x.price,x.gross,x.discount
FROM jsonb_to_recordset(@lines::jsonb) AS x(variant uuid,unit text,quantity numeric,extras text[],price bigint,gross bigint,discount bigint,n int)
JOIN tezroq.variants v ON v.organization_id= @organization_id::uuid AND v.store_id= @store_id::uuid AND v.id=x.variant
JOIN tezroq.products p ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id)
WHERE p.status='published' FOR SHARE OF p;

-- Unpaid orders keep stock from other buyers.
-- name: CountBuyerHolds :one
SELECT count(*) FROM tezroq.orders o JOIN tezroq.reservations r ON (r.organization_id,r.store_id,r.id)=(o.organization_id,o.store_id,o.reservation_id)
WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.actor_id= @actor_id
AND o.status='pending' AND r.status='active' AND r.expires_at>clock_timestamp();

-- The other variants of the products of the short lines that a buyer can order
-- from this warehouse now. A variant of the basket is not an alternative.
-- name: ListRemainingVariants :many
SELECT short.id::text AS short_id,v.id::text AS variant_id,
 ARRAY(SELECT u.value FROM unnest(v.combination) WITH ORDINALITY u(value,n) WHERE u.n%2=0 ORDER BY u.n)::text[] AS options,
 v.price_minor::text AS price_minor,trim_scale(v.free)::text AS available
FROM tezroq.variants short
JOIN tezroq.products p ON (p.organization_id,p.store_id,p.id)=(short.organization_id,short.store_id,short.product_id) AND p.status='published'
CROSS JOIN LATERAL (SELECT x.id,x.combination,x.price_minor,b.on_hand-b.reserved AS free FROM tezroq.variants x
 JOIN tezroq.stock_balances b ON (b.organization_id,b.store_id,b.variant_id)=(x.organization_id,x.store_id,x.id) AND b.warehouse_id= @warehouse_id
 WHERE (x.organization_id,x.store_id,x.product_id)=(p.organization_id,p.store_id,p.id)
 AND x.active AND x.price_minor>0 AND b.on_hand>b.reserved AND x.id<>ALL(@basket::uuid[]) ORDER BY x.id LIMIT 20) v
WHERE short.organization_id= @organization_id AND short.store_id= @store_id AND short.id=ANY(@short::uuid[])
ORDER BY short.id,v.id;
