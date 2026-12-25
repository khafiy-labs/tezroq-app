-- Returns the latest version and the active version, the newest first. One row
-- is both when the latest version is active.
-- name: ListSalesPolicies :many
SELECT p.version,p.terms,p.created_at,p.activated_at FROM tezroq.sales_policies p
WHERE p.organization_id= @organization_id AND p.store_id= @store_id AND p.version IN (
 (SELECT max(l.version) FROM tezroq.sales_policies l WHERE l.organization_id= @organization_id AND l.store_id= @store_id),
 (SELECT max(a.version) FROM tezroq.sales_policies a WHERE a.organization_id= @organization_id AND a.store_id= @store_id AND a.activated_at IS NOT NULL))
ORDER BY p.version DESC;

-- Two edits of one version meet on the primary key.
-- name: AddSalesPolicy :execrows
INSERT INTO tezroq.sales_policies(organization_id,store_id,version,terms,actor_id)
VALUES (@organization_id,@store_id,@version,@terms,@actor_id) ON CONFLICT DO NOTHING;

-- name: ActivateSalesPolicy :execrows
UPDATE tezroq.sales_policies p SET activated_at=clock_timestamp()
WHERE p.organization_id= @organization_id AND p.store_id= @store_id AND p.version= @version AND p.activated_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM tezroq.sales_policies n WHERE n.organization_id= @organization_id AND n.store_id= @store_id AND n.version> @version);

-- name: SetDeliveryRate :execrows
UPDATE tezroq.stores SET delivery_rates= @rates::jsonb
WHERE organization_id= @organization_id AND id= @store_id;
