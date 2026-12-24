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
