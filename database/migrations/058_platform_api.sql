-- +goose Up
-- Every function checks the authenticated actor itself. A mistake in an HTTP
-- handler therefore cannot expose the data of other stores.
CREATE POLICY platform_owners ON tezroq.memberships FOR SELECT TO tezroq_migrate USING (role='owner');

-- True while the store is suspended and the actor is not a platform admin with open access.
CREATE FUNCTION tezroq.store_frozen(org uuid, shop uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS (SELECT FROM tezroq.stores WHERE organization_id=org AND id=shop AND suspended_at IS NOT NULL)
 AND tezroq.support_until(org,shop,nullif(current_setting('app.actor_id',true),'')::uuid) IS NULL
$$;
-- The store that the actor opened, for the store list of the admin panel.
CREATE FUNCTION tezroq.support_store() RETURNS TABLE(organization_id uuid,store_id uuid,name text,slug text,suspended_reason text,until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.organization_id,s.id,s.name,s.slug,s.suspended_reason,a.expires_at
 FROM tezroq.support_access a JOIN tezroq.stores s ON (s.organization_id,s.id)=(a.organization_id,a.store_id)
 WHERE a.user_id=nullif(current_setting('app.actor_id',true),'')::uuid AND a.closed_at IS NULL
 AND tezroq.support_until(a.organization_id,a.store_id,a.user_id) IS NOT NULL
$$;

-- One row for each store. Only the functions below read it.
CREATE VIEW tezroq.platform_store_rows AS
 SELECT s.organization_id,s.id,s.name,s.slug,s.currency,s.created_at,s.suspended_at,s.suspended_reason,
 s.product_limit,s.monthly_product_limit,coalesce(f.products,0) AS products,f.last_order_at,
 coalesce(d.sales,0)::bigint AS sales,coalesce(d.orders,0)::bigint AS orders,
 (SELECT coalesce(u.email,u.name,'') FROM tezroq.memberships m JOIN tezroq.users u ON u.id=m.user_id
  WHERE m.organization_id=s.organization_id AND m.store_id=s.id AND m.role='owner' AND m.blocked_at IS NULL
  ORDER BY u.email NULLS LAST,u.id LIMIT 1) AS owner
 FROM tezroq.stores s
 LEFT JOIN tezroq.store_facts f ON (f.organization_id,f.store_id)=(s.organization_id,s.id)
 LEFT JOIN LATERAL (SELECT sum(sales_minor) AS sales,sum(orders) AS orders FROM tezroq.store_days
  WHERE organization_id=s.organization_id AND store_id=s.id AND currency=s.currency
  AND day>(now() AT TIME ZONE s.time_zone)::date-30) d ON true;
REVOKE ALL ON tezroq.platform_store_rows FROM PUBLIC,tezroq_api,tezroq_worker;

CREATE FUNCTION tezroq.platform_row(r tezroq.platform_store_rows) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('store_id',r.id,'name',r.name,'slug',r.slug,'owner',coalesce(r.owner,''),'currency',r.currency,
 'created_at',r.created_at,'suspended_at',r.suspended_at,'suspended_reason',r.suspended_reason,
 'product_limit',r.product_limit,'monthly_product_limit',r.monthly_product_limit,'products',r.products,
 'last_order_at',r.last_order_at,'sales_minor',r.sales::text,'orders',r.orders)
$$;
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_overview(days integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE today date := (now() AT TIME ZONE 'Asia/Tashkent')::date;
BEGIN
 IF NOT tezroq.platform_actor() THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH period AS (
  SELECT *,day>today-days AS recent FROM tezroq.store_days WHERE day>today-2*days AND day<=today
 ), totals AS (
  SELECT currency,recent,sum(sales_minor) AS sales,sum(receipts_minor) AS receipts,sum(refunds_minor) AS refunds,sum(orders) AS orders
  FROM period GROUP BY 1,2
 ), top AS (
  SELECT p.store_id,s.name,p.currency,sum(p.sales_minor) AS sales,sum(p.orders) AS orders,
  row_number() OVER (PARTITION BY p.currency ORDER BY sum(p.sales_minor) DESC,p.store_id) AS place
  FROM period p JOIN tezroq.stores s ON (s.organization_id,s.id)=(p.organization_id,p.store_id)
  WHERE recent GROUP BY 1,2,3 HAVING sum(p.sales_minor)>0
 ), quiet AS (
  SELECT s.id,s.name,f.last_order_at FROM tezroq.stores s
  LEFT JOIN tezroq.store_facts f ON (f.organization_id,f.store_id)=(s.organization_id,s.id)
  WHERE s.suspended_at IS NULL AND coalesce(f.last_order_at,s.created_at,'-infinity')<now()-interval '7 days'
  ORDER BY f.last_order_at DESC NULLS LAST,s.id LIMIT 10
 ) SELECT jsonb_build_object(
  'refreshed_at',(SELECT stats FROM jobs.monitor),
  'stores',(SELECT jsonb_build_object('total',count(*),'suspended',count(suspended_at),
   'new',count(*) FILTER (WHERE (created_at AT TIME ZONE 'Asia/Tashkent')::date>today-days),
   'active',(SELECT count(DISTINCT store_id) FROM period WHERE recent AND orders>0)) FROM tezroq.stores),
  'totals',coalesce((SELECT jsonb_agg(x ORDER BY x->>'currency') FROM (
   SELECT jsonb_build_object('currency',currency,
    'sales_minor',coalesce(sum(sales) FILTER (WHERE recent),0)::text,'previous_sales_minor',coalesce(sum(sales) FILTER (WHERE NOT recent),0)::text,
    'receipts_minor',coalesce(sum(receipts) FILTER (WHERE recent),0)::text,'previous_receipts_minor',coalesce(sum(receipts) FILTER (WHERE NOT recent),0)::text,
    'refunds_minor',coalesce(sum(refunds) FILTER (WHERE recent),0)::text,'previous_refunds_minor',coalesce(sum(refunds) FILTER (WHERE NOT recent),0)::text,
    'orders',coalesce(sum(orders) FILTER (WHERE recent),0),'previous_orders',coalesce(sum(orders) FILTER (WHERE NOT recent),0)) AS x
   FROM totals GROUP BY currency) t),'[]'),
  'days',coalesce((SELECT jsonb_agg(jsonb_build_object('day',day,'currency',currency,'sales_minor',sales::text,'orders',orders) ORDER BY day,currency)
   FROM (SELECT day,currency,sum(sales_minor) AS sales,sum(orders) AS orders FROM period WHERE recent GROUP BY 1,2) d),'[]'),
  'until',today,
  'top',coalesce((SELECT jsonb_agg(jsonb_build_object('store_id',store_id,'name',name,'currency',currency,'sales_minor',sales::text,'orders',orders)
   ORDER BY currency,place) FROM top WHERE place<=5),'[]'),
  'quiet',coalesce((SELECT jsonb_agg(jsonb_build_object('store_id',id,'name',name,'last_order_at',last_order_at)
   ORDER BY last_order_at DESC NULLS LAST,id) FROM quiet),'[]')));
END
$$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_stores(q text, state text, sort text, after uuid, size integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT tezroq.platform_actor() THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH found AS (
  SELECT r,r.id,row_number() OVER (ORDER BY
   CASE WHEN sort='sales' THEN r.sales END DESC,
   CASE WHEN sort='new' THEN r.created_at END DESC NULLS LAST,
   CASE WHEN sort='last_order' THEN r.last_order_at END DESC NULLS LAST,
   lower(r.name),r.id) AS place
  FROM tezroq.platform_store_rows r
  WHERE (state='' OR (state='suspended')=(r.suspended_at IS NOT NULL))
  AND (q='' OR strpos(lower(r.name),lower(q))>0 OR strpos(r.slug,lower(q))>0 OR strpos(lower(r.owner),lower(q))>0)
 ), page AS (
  SELECT * FROM found WHERE place>coalesce((SELECT place FROM found WHERE id=after),0) ORDER BY place LIMIT size+1
 ) SELECT jsonb_build_object(
  'items',coalesce((SELECT jsonb_agg(tezroq.platform_row(r) ORDER BY place) FROM (SELECT * FROM page ORDER BY place LIMIT size) x),'[]'),
  'next_cursor',CASE WHEN (SELECT count(*) FROM page)>size THEN (SELECT id FROM page ORDER BY place OFFSET size-1 LIMIT 1) END));
END
$$;
-- +goose StatementEnd
-- NULL for an unknown store.
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_store(shop uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 old_org text := coalesce(current_setting('app.organization_id',true),'');
 old_store text := coalesce(current_setting('app.store_id',true),'');
 r tezroq.platform_store_rows; created bigint; monthly bigint; zone text;
BEGIN
 IF NOT tezroq.platform_actor() THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO r FROM tezroq.platform_store_rows WHERE id=shop;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT time_zone INTO zone FROM tezroq.stores WHERE id=shop;
 PERFORM set_config('app.organization_id',r.organization_id::text,true),set_config('app.store_id',shop::text,true);
 SELECT coalesce(sum(products),0),coalesce(sum(products) FILTER (WHERE month_start=date_trunc('month',now() AT TIME ZONE zone)::date),0)
 INTO created,monthly FROM tezroq.quota_usage WHERE organization_id=r.organization_id AND store_id=shop;
 PERFORM set_config('app.organization_id',old_org,true),set_config('app.store_id',old_store,true);
 RETURN tezroq.platform_row(r)||jsonb_build_object('created_products',created,'created_products_month',monthly,
  'until',(now() AT TIME ZONE zone)::date,
  'owners',coalesce((SELECT jsonb_agg(jsonb_build_object('email',coalesce(u.email,''),'name',coalesce(u.name,'')) ORDER BY u.email,u.id)
   FROM tezroq.memberships m JOIN tezroq.users u ON u.id=m.user_id
   WHERE m.organization_id=r.organization_id AND m.store_id=shop AND m.role='owner' AND m.blocked_at IS NULL),'[]'),
  'days',coalesce((SELECT jsonb_agg(jsonb_build_object('day',day,'currency',currency,'sales_minor',sales_minor::text,'orders',orders) ORDER BY day)
   FROM tezroq.store_days WHERE organization_id=r.organization_id AND store_id=shop AND currency=r.currency
   AND day>(now() AT TIME ZONE zone)::date-30),'[]'),
  'accesses',coalesce((SELECT jsonb_agg(jsonb_build_object('email',email,'opened_at',opened_at,'ended_at',ended_at) ORDER BY opened_at DESC)
   FROM (SELECT coalesce(u.email,'') AS email,a.opened_at,coalesce(a.closed_at,a.expires_at) AS ended_at
    FROM tezroq.support_access a JOIN tezroq.users u ON u.id=a.user_id
    WHERE a.organization_id=r.organization_id AND a.store_id=shop ORDER BY a.opened_at DESC LIMIT 20) x),'[]'));
END
$$;
-- +goose StatementEnd
-- Changes one store under its own tenant context. Returns false for an unknown store.
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_change(shop uuid, change jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 org uuid;
 old_org text := coalesce(current_setting('app.organization_id',true),'');
 old_store text := coalesce(current_setting('app.store_id',true),'');
BEGIN
 IF NOT tezroq.platform_actor() THEN RAISE insufficient_privilege; END IF;
 SELECT organization_id INTO org FROM tezroq.stores WHERE id=shop;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM set_config('app.organization_id',org::text,true),set_config('app.store_id',shop::text,true);
 UPDATE tezroq.stores SET
  product_limit=CASE WHEN change ? 'product_limit' THEN (change->>'product_limit')::bigint ELSE product_limit END,
  monthly_product_limit=CASE WHEN change ? 'monthly_product_limit' THEN (change->>'monthly_product_limit')::bigint ELSE monthly_product_limit END,
  suspended_at=CASE WHEN NOT change ? 'suspended_reason' THEN suspended_at
   WHEN change->>'suspended_reason' IS NULL THEN NULL ELSE coalesce(suspended_at,now()) END,
  suspended_reason=CASE WHEN change ? 'suspended_reason' THEN change->>'suspended_reason' ELSE suspended_reason END
 WHERE organization_id=org AND id=shop;
 PERFORM set_config('app.organization_id',old_org,true),set_config('app.store_id',old_store,true);
 RETURN true;
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.platform_row FROM PUBLIC,tezroq_api,tezroq_worker;
REVOKE ALL ON FUNCTION tezroq.store_frozen,tezroq.support_store,tezroq.platform_overview,tezroq.platform_stores,
 tezroq.platform_store,tezroq.platform_change FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.store_frozen,tezroq.support_store,tezroq.platform_overview,tezroq.platform_stores,
 tezroq.platform_store,tezroq.platform_change TO tezroq_api;

-- +goose Down
DROP FUNCTION tezroq.platform_change,tezroq.platform_store,tezroq.platform_stores,tezroq.platform_overview,tezroq.platform_row;
DROP VIEW tezroq.platform_store_rows;
DROP FUNCTION tezroq.support_store,tezroq.store_frozen;
DROP POLICY platform_owners ON tezroq.memberships;
