-- name: FindOrderByKey :one
SELECT id::text,request_hash FROM tezroq.orders
WHERE organization_id= @organization_id AND store_id= @store_id AND actor_id= @actor_id AND request_key= @request_key;

-- name: GetCheckoutStore :one
SELECT s.currency,s.delivery_rates,(s.delivery_rates<>'{}')::bool AS delivers,
 coalesce((SELECT max(v.version) FROM tezroq.settings_versions v WHERE v.organization_id=s.organization_id AND v.store_id=s.id),0)::bigint AS settings_version
FROM tezroq.stores s WHERE s.organization_id= @organization_id AND s.id= @id;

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
WHERE v.organization_id= @organization_id AND v.store_id= @store_id AND v.id=ANY(@ids::uuid[]) AND v.price_minor IS NOT NULL AND p.status='published'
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
