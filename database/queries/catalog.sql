-- A buyer can see these variants, but a direct order cannot sell them. Without
-- a product or a variant it checks the whole store.
-- name: LacksPrice :one
SELECT EXISTS (
 SELECT 1 FROM tezroq.variants v JOIN tezroq.products p ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id)
 WHERE v.organization_id= @organization_id AND v.store_id= @store_id AND p.status='published' AND v.active AND coalesce(v.price_minor,0)=0
 AND (sqlc.narg(product_id)::uuid IS NULL OR v.product_id=sqlc.narg(product_id)::uuid)
 AND (sqlc.narg(variant_id)::uuid IS NULL OR v.id=sqlc.narg(variant_id)::uuid)
);

-- A store without an active policy sells directly.
-- name: GetSalesPath :one
SELECT coalesce((SELECT p.terms->>'path' FROM tezroq.sales_policies p
 WHERE p.organization_id= @organization_id AND p.store_id= @store_id AND p.activated_at IS NOT NULL
 ORDER BY p.version DESC LIMIT 1),'direct')::text AS path;

-- The price zero is a price that the seller and the buyer agree later, so
-- buyers never see it as a sum.
-- name: ListShowcase :many
SELECT p.id::text AS id,s.currency,coalesce(min(v.price_minor) FILTER (WHERE v.price_minor>0),0)::bigint AS low,coalesce(max(v.price_minor),0)::bigint AS high,
 ARRAY(SELECT m.media_id::text FROM tezroq.product_media m
 WHERE (m.organization_id,m.store_id,m.product_id)=(p.organization_id,p.store_id,p.id) ORDER BY m.id)::text[] AS media,
 coalesce(jsonb_agg(jsonb_build_object('id',v.id,'combination',v.combination,'price_minor',nullif(v.price_minor,0)::text) ORDER BY v.id)
 FILTER (WHERE v.id IS NOT NULL),'[]')::jsonb AS variants,p.description,p.characteristics
FROM tezroq.products p JOIN tezroq.stores s ON (s.organization_id,s.id)=(p.organization_id,p.store_id)
LEFT JOIN tezroq.variants v ON (v.organization_id,v.store_id,v.product_id)=(p.organization_id,p.store_id,p.id) AND v.active
WHERE p.organization_id= @organization_id AND p.store_id= @store_id AND p.id=ANY(@ids::uuid[])
GROUP BY p.organization_id,p.store_id,p.id,s.currency,p.description,p.characteristics;

-- name: IsVariantActive :one
SELECT active FROM tezroq.variants WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id;

-- The request takes the identifier of its future product. No row means that an
-- earlier request has the same key.
-- name: ClaimProductRequest :one
INSERT INTO tezroq.product_requests(organization_id,store_id,user_id,key,digest)
VALUES(@organization_id,@store_id,@user_id,@key,@digest) ON CONFLICT DO NOTHING RETURNING product_id;

-- name: GetProductRequest :one
SELECT product_id,digest FROM tezroq.product_requests
WHERE organization_id= @organization_id AND store_id= @store_id AND user_id= @user_id AND key= @key;

-- name: AddProduct :one
INSERT INTO tezroq.products(organization_id,store_id,id,category_id,name,unit,description,characteristics)
VALUES(@organization_id,@store_id,coalesce(sqlc.narg(id)::uuid,gen_random_uuid()),@category_id,@name,@unit,@description,@characteristics)
RETURNING id;

-- The database gives a code to a variant with an empty SKU.
-- name: AddVariant :one
INSERT INTO tezroq.variants(organization_id,store_id,product_id,sku,barcode,combination)
VALUES(@organization_id,@store_id,@product_id,@sku,nullif(@barcode::text,''),@combination::text[]) RETURNING id;

-- name: PriceVariant :exec
UPDATE tezroq.variants SET price_minor= sqlc.narg(price_minor)::bigint,extras=coalesce(sqlc.narg(extras)::jsonb,'{}')
WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id;

-- name: ListVariantCodes :many
SELECT sku,combination FROM tezroq.variants
WHERE organization_id= @organization_id AND store_id= @store_id AND product_id= @product_id ORDER BY id;

-- A product of the store has or had the SKU.
-- name: IsSKUUsed :one
SELECT EXISTS(SELECT 1 FROM tezroq.sku_history WHERE organization_id= @organization_id AND store_id= @store_id AND sku= @sku);
