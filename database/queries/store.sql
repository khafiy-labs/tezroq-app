-- name: IsStoreMember :one
SELECT EXISTS (SELECT FROM tezroq.memberships
WHERE organization_id= @organization_id AND store_id= @store_id AND user_id= @user_id AND blocked_at IS NULL);

-- name: IsStoreFrozen :one
SELECT tezroq.store_frozen(@organization_id::uuid,@store_id::uuid)::bool AS frozen;

-- name: ListUserStores :many
SELECT s.organization_id::text AS organization_id,s.id::text AS store_id,s.name,s.slug,m.role,
 array(SELECT p.permission FROM tezroq.role_permissions p WHERE p.role=m.role ORDER BY p.permission)::text[] AS permissions,
 coalesce(s.suspended_reason,'')::text AS suspended_reason,
 coalesce((SELECT CASE WHEN u.completed_at IS NULL THEN 'pending' ELSE 'done' END FROM tezroq.store_setups u
  WHERE u.organization_id=s.organization_id AND u.store_id=s.id),'')::text AS setup,
 (NOT EXISTS (SELECT FROM tezroq.store_setups l WHERE l.organization_id=s.organization_id AND l.store_id=s.id AND l.launched_at IS NULL))::bool AS launched,
 coalesce((SELECT h.hidden FROM tezroq.store_panels h WHERE h.organization_id=s.organization_id AND h.store_id=s.id),'{}')::text[] AS hidden_sections
FROM tezroq.memberships m JOIN tezroq.stores s ON s.organization_id=m.organization_id AND s.id=m.store_id
WHERE m.user_id= @user_id AND m.blocked_at IS NULL ORDER BY s.name,s.id LIMIT 200;

-- name: IsPlatformActor :one
SELECT tezroq.platform_actor()::bool AS platform;

-- name: GetSupportStore :one
SELECT a.organization_id::text AS organization_id,a.store_id::text AS store_id,a.name::text AS name,a.slug::text AS slug,
 a.until::timestamptz AS until,coalesce(a.suspended_reason,'')::text AS suspended_reason,
 array(SELECT p.permission FROM tezroq.role_permissions p WHERE p.role='owner' ORDER BY p.permission)::text[] AS permissions
FROM tezroq.support_store() a;

-- name: GetStore :one
SELECT organization_id::text,id::text AS store_id,name,slug,time_zone,locale,currency
FROM tezroq.stores WHERE organization_id= @organization_id AND id= @id;

-- name: UpdateStore :exec
UPDATE tezroq.stores SET slug=coalesce(sqlc.narg(slug)::text,slug),time_zone=coalesce(sqlc.narg(time_zone)::text,time_zone),
 locale=coalesce(sqlc.narg(locale)::text,locale),currency=coalesce(sqlc.narg(currency)::text,currency),name=coalesce(sqlc.narg(name)::text,name)
WHERE organization_id= @organization_id AND id= @id;

-- A nil list of branches means every branch.
-- name: ListBranches :many
SELECT id::text,name FROM tezroq.branches
WHERE organization_id= @organization_id AND store_id= @store_id AND (@branches::uuid[] IS NULL OR id=ANY(@branches::uuid[]))
ORDER BY name,id LIMIT 200;

-- name: GetBranch :one
SELECT id::text,name FROM tezroq.branches WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id;

-- name: CountBranches :one
SELECT count(*) FROM tezroq.branches WHERE organization_id= @organization_id AND store_id= @store_id AND id=ANY(@ids::uuid[]);

-- The slug is a setting of the transaction, because the row policy reads it.
-- name: SetShopSlug :exec
SELECT set_config('app.shop_slug',@slug::text,true);

-- name: FindShop :one
SELECT organization_id::text,id::text AS store_id,name,currency,(suspended_at IS NOT NULL)::bool AS suspended
FROM tezroq.stores WHERE slug= @slug;

-- name: GetDefaultWarehouse :one
SELECT id::text FROM tezroq.warehouses WHERE organization_id= @organization_id AND store_id= @store_id AND is_default;

-- name: GetSettingsVersion :one
SELECT layers FROM tezroq.settings_versions WHERE organization_id= @organization_id AND store_id= @store_id AND version= @version;

-- name: AddSettingsVersion :execrows
INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id)
VALUES (@organization_id,@store_id,@version,1,@layers,@actor_id) ON CONFLICT DO NOTHING;

-- Reads the plan and the latest revision in one statement.
-- name: GetStoreConfig :one
SELECT coalesce(v.version,0)::bigint AS version,coalesce(v.layers,'{}')::jsonb AS layers,s.staff_invite_entitled
FROM tezroq.stores s LEFT JOIN LATERAL (
 SELECT x.version,x.layers FROM tezroq.settings_versions x
 WHERE x.organization_id=s.organization_id AND x.store_id=s.id ORDER BY x.version DESC LIMIT 1
) v ON true WHERE s.organization_id= @organization_id AND s.id= @store_id;

-- name: GetAdvancePolicy :one
SELECT s.advance_minor,coalesce((SELECT v.layers FROM tezroq.settings_versions v
 WHERE v.organization_id=s.organization_id AND v.store_id=s.id AND v.version= @version),'{}')::jsonb AS layers
FROM tezroq.stores s WHERE s.organization_id= @organization_id AND s.id= @store_id;

-- name: Now :one
SELECT now()::timestamptz AS now;

-- The WHERE clause repeats what the row policy enforces.
-- name: ListStoreEvents :many
SELECT id::text,kind,order_id,created_at FROM tezroq.outbox
WHERE organization_id= @organization_id AND store_id= @store_id AND created_at> @since
AND CASE split_part(kind,'.',1) WHEN 'order' THEN @orders::bool WHEN 'payment' THEN @finance::bool WHEN 'refund' THEN @finance::bool
 WHEN 'stock' THEN @stock::bool WHEN 'inventory' THEN @stock::bool WHEN 'chat' THEN @chat::bool ELSE true END
ORDER BY created_at,id LIMIT 500;

-- name: LockStoreQuota :one
SELECT product_limit,monthly_product_limit,time_zone FROM tezroq.stores
WHERE organization_id= @organization_id AND id= @id FOR UPDATE;

-- name: ConsumeProductQuota :execrows
WITH period AS (
 SELECT date_trunc('month',statement_timestamp() AT TIME ZONE @time_zone::text)::date AS start_date
), usage_counts AS (
 SELECT coalesce(sum(q.products),0) AS lifetime,
 coalesce(sum(q.products) FILTER (WHERE q.month_start=period.start_date),0) AS current_month
 FROM tezroq.quota_usage q CROSS JOIN period WHERE q.organization_id= @organization_id::uuid AND q.store_id= @store_id::uuid
)
INSERT INTO tezroq.quota_usage AS u (organization_id,store_id,month_start,products)
SELECT @organization_id::uuid,@store_id::uuid,period.start_date,1 FROM period CROSS JOIN usage_counts
WHERE (sqlc.narg(product_limit)::bigint IS NULL OR usage_counts.lifetime<sqlc.narg(product_limit)::bigint)
AND (sqlc.narg(monthly_limit)::bigint IS NULL OR usage_counts.current_month<sqlc.narg(monthly_limit)::bigint)
ON CONFLICT (organization_id,store_id,month_start) DO UPDATE SET products=u.products+1;

-- Whether buyers have something to see or to buy.
-- name: HasOffer :one
SELECT EXISTS (SELECT 1 FROM tezroq.products p JOIN tezroq.variants v ON (v.organization_id,v.store_id,v.product_id)=(p.organization_id,p.store_id,p.id)
 WHERE p.organization_id= @organization_id AND p.store_id= @store_id AND p.status='published' AND v.active
 AND (v.price_minor>0 OR (SELECT a.terms->>'path' FROM tezroq.sales_policies a
  WHERE a.organization_id= @organization_id AND a.store_id= @store_id AND a.activated_at IS NOT NULL ORDER BY a.version DESC LIMIT 1)='quote')) AS has_product;

-- A real order can reserve at least one unit in the checkout's default warehouse.
-- name: HasAvailableOpeningOffer :one
SELECT EXISTS (SELECT 1 FROM tezroq.products p
 JOIN tezroq.variants v ON (v.organization_id,v.store_id,v.product_id)=(p.organization_id,p.store_id,p.id)
 JOIN tezroq.stock_balances b ON (b.organization_id,b.store_id,b.variant_id)=(v.organization_id,v.store_id,v.id)
 JOIN tezroq.warehouses w ON (w.organization_id,w.store_id,w.id)=(b.organization_id,b.store_id,b.warehouse_id) AND w.is_default
 WHERE p.organization_id= @organization_id AND p.store_id= @store_id AND p.status='published' AND v.active AND v.price_minor>0
 AND b.on_hand>b.reserved AND (p.unit<>'dona' OR b.on_hand-b.reserved>=1)) AS available;

-- name: SetDeliveryRate :execrows
UPDATE tezroq.stores SET delivery_rates= @rates::jsonb
WHERE organization_id= @organization_id AND id= @store_id;
