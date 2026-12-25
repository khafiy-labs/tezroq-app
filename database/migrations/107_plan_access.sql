-- +goose Up
-- Each function reads the store from the tenant context. Without a context the
-- answer is empty, and the caller refuses the action.
CREATE FUNCTION tezroq.plan_month(moment timestamptz) RETURNS date
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT date_trunc('month',moment AT TIME ZONE 'Asia/Tashkent')::date
$$;

-- A paid plan works for 72 hours after its end, except after a scheduled end.
CREATE FUNCTION tezroq.plan_access_until(plan_code text,ends_at timestamptz,expiry_grace boolean) RETURNS timestamptz
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT ends_at+CASE WHEN expiry_grace AND plan_code<>'free' THEN interval '72 hours' ELSE interval '0' END
$$;

-- An active paid grant is first, then a paid grant in its 72 hours, then Free.
CREATE FUNCTION tezroq.store_plan(moment timestamptz)
RETURNS TABLE(plan_code text,plan_version integer,grant_id uuid)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 WITH tenant AS (
  SELECT nullif(current_setting('app.organization_id',true),'')::uuid AS org,
   nullif(current_setting('app.store_id',true),'')::uuid AS shop
 ), grants AS (
  SELECT g.plan_code,g.plan_version,g.id,g.starts_at,g.ends_at,
   tezroq.plan_access_until(g.plan_code,g.ends_at,g.expiry_grace) AS access_until
  FROM tezroq.store_plan_grants g JOIN tenant t ON g.organization_id=t.org AND g.store_id=t.shop
  WHERE g.starts_at<=moment AND (g.ends_at IS NULL OR g.ends_at>g.starts_at)
 )
 SELECT c.plan_code,c.plan_version,c.id FROM (
  SELECT g.plan_code,g.plan_version,g.id,g.starts_at,CASE WHEN g.plan_code='free' THEN 2 WHEN moment<g.ends_at THEN 0 ELSE 1 END AS place
  FROM grants g WHERE g.access_until IS NULL OR moment<g.access_until
  UNION ALL
  (SELECT v.plan_code,v.version,NULL,NULL,3 FROM tezroq.plan_versions v,tenant t
   WHERE v.plan_code='free' AND v.published_at<=moment AND t.org IS NOT NULL AND t.shop IS NOT NULL
   ORDER BY v.version DESC LIMIT 1)
 ) c ORDER BY c.place,c.starts_at DESC LIMIT 1
$$;

-- The limit of a metric. A feature has 1 or 0. An unknown metric has NULL.
CREATE FUNCTION tezroq.plan_limit(metric_code text,moment timestamptz) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 -- LEAST ignores NULL, so a missing value must not become the ceiling.
 SELECT CASE WHEN r.amount IS NOT NULL THEN least(m.ceiling,r.amount) END
 FROM tezroq.plan_metrics m CROSS JOIN LATERAL (SELECT coalesce(
  (SELECT o.amount FROM tezroq.plan_overrides o
   WHERE o.organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
    AND o.store_id=nullif(current_setting('app.store_id',true),'')::uuid
    AND o.metric=m.code AND o.starts_at<=moment AND moment<o.ends_at),
  (SELECT coalesce(e.amount,e.enabled::integer) FROM tezroq.store_plan(moment) p
   JOIN tezroq.plan_entitlements e ON e.plan_code=p.plan_code AND e.plan_version=p.plan_version AND e.metric=m.code)
 ) AS amount) r WHERE m.code=metric_code
$$;

-- The usage of a metric. SECURITY DEFINER gives the API, the worker and the
-- operator the same number. source is the product of the metric product_images.
-- +goose StatementBegin
CREATE FUNCTION tezroq.plan_used(metric_code text,moment timestamptz,source uuid DEFAULT NULL) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 org uuid := nullif(current_setting('app.organization_id',true),'')::uuid;
 shop uuid := nullif(current_setting('app.store_id',true),'')::uuid;
BEGIN
 IF org IS NULL OR shop IS NULL THEN RETURN NULL; END IF;
 RETURN CASE metric_code
  WHEN 'products' THEN (SELECT count(*) FROM tezroq.products p WHERE p.organization_id=org AND p.store_id=shop AND p.status<>'archived')
  WHEN 'skus' THEN (SELECT count(*) FROM tezroq.variants v JOIN tezroq.products p
   ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id)
   WHERE v.organization_id=org AND v.store_id=shop AND v.active AND p.status<>'archived')
  WHEN 'categories' THEN (SELECT count(*) FROM tezroq.categories c WHERE c.organization_id=org AND c.store_id=shop)
  WHEN 'product_images' THEN (SELECT count(*) FROM tezroq.product_media m WHERE m.organization_id=org AND m.store_id=shop AND m.product_id=source)
  -- One owner is free. A second owner takes a place, so the role cannot hide an employee.
  WHEN 'staff' THEN greatest((SELECT count(*) FROM tezroq.memberships m WHERE m.organization_id=org AND m.store_id=shop AND m.blocked_at IS NULL)-1,0)
   +(SELECT count(*) FROM tezroq.invitations i WHERE i.organization_id=org AND i.store_id=shop
    AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>moment)
  WHEN 'orders' THEN greatest((SELECT count(*) FROM tezroq.order_history h WHERE h.organization_id=org AND h.store_id=shop AND h.version=1
    AND h.created_at>=tezroq.plan_month(moment)::timestamp AT TIME ZONE 'Asia/Tashkent'
    AND h.created_at<(tezroq.plan_month(moment)+interval '1 month') AT TIME ZONE 'Asia/Tashkent')
   +(SELECT coalesce(sum(e.delta),0) FROM tezroq.plan_usage_events e WHERE e.organization_id=org AND e.store_id=shop
    AND e.metric='orders' AND e.period=tezroq.plan_month(moment)),0)
  WHEN 'import_rows' THEN (SELECT coalesce(sum(e.delta),0) FROM tezroq.plan_usage_events e WHERE e.organization_id=org AND e.store_id=shop
    AND e.metric='import_rows' AND e.period=tezroq.plan_month(moment))
  WHEN 'import_job_rows' THEN 0
 END;
END $$;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE FUNCTION tezroq.note_plan_refusal(metric_code text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO tezroq.plan_usage AS u (organization_id,store_id,metric,period,shadow_refused)
 VALUES(current_setting('app.organization_id')::uuid,current_setting('app.store_id')::uuid,metric_code,tezroq.plan_month(clock_timestamp()),1)
 ON CONFLICT(organization_id,store_id,metric,period) DO UPDATE SET shadow_refused=u.shadow_refused+1
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.plan_month,tezroq.plan_access_until,tezroq.store_plan,tezroq.plan_limit,tezroq.plan_used,tezroq.note_plan_refusal FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tezroq.plan_month,tezroq.plan_access_until,tezroq.store_plan,tezroq.plan_limit,tezroq.plan_used TO tezroq_api,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.note_plan_refusal TO tezroq_api;

-- +goose Down
DROP FUNCTION tezroq.note_plan_refusal,tezroq.plan_used,tezroq.plan_limit,tezroq.store_plan,tezroq.plan_access_until,tezroq.plan_month;
