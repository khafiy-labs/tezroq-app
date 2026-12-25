-- +goose Up
-- The size lets the plan count the files of the catalog. An older file has no
-- size, so it does not count.
ALTER TABLE tezroq.media ADD COLUMN bytes bigint, ADD COLUMN purpose text NOT NULL DEFAULT 'catalog';
ALTER TABLE tezroq.media ADD CONSTRAINT media_bytes CHECK(bytes>0) NOT VALID;
ALTER TABLE tezroq.media ADD CONSTRAINT media_purpose CHECK(purpose IN ('catalog','receipt')) NOT VALID;
ALTER TABLE tezroq.media VALIDATE CONSTRAINT media_bytes;
ALTER TABLE tezroq.media VALIDATE CONSTRAINT media_purpose;
COMMENT ON COLUMN tezroq.media.bytes IS 'Size of the original file. The upload reserves it before the file is stored';
COMMENT ON COLUMN tezroq.media.purpose IS 'A receipt of a buyer takes no place in the plan';
GRANT UPDATE(bytes) ON tezroq.media TO tezroq_api;
ALTER TABLE tezroq.media NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.payment_attempts NO FORCE ROW LEVEL SECURITY;
UPDATE tezroq.media m SET purpose='receipt' FROM tezroq.payment_attempts a
WHERE (a.organization_id,a.store_id,a.receipt_id)=(m.organization_id,m.store_id,m.id);
ALTER TABLE tezroq.payment_attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.media FORCE ROW LEVEL SECURITY;
CREATE POLICY plan_usage ON tezroq.media FOR SELECT TO tezroq_migrate USING(true);
-- The cleanup keeps its own condition for a file with an expiry.
CREATE POLICY unused ON tezroq.media FOR UPDATE TO tezroq_migrate USING(expires_at IS NULL) WITH CHECK(true);

-- A file that no record uses expires in one hour, and the cleanup deletes it.
-- The row lock comes first. Then the check sees each committed use of the file.
-- +goose StatementBegin
CREATE FUNCTION tezroq.expire_unused_media() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD.media_id IS NULL OR TG_OP='UPDATE' AND NEW.media_id IS NOT DISTINCT FROM OLD.media_id THEN RETURN NULL; END IF;
 PERFORM FROM tezroq.media WHERE organization_id=OLD.organization_id AND store_id=OLD.store_id AND id=OLD.media_id
  AND expires_at IS NULL AND bytes IS NOT NULL AND purpose='catalog' FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF EXISTS(SELECT FROM tezroq.product_media WHERE organization_id=OLD.organization_id AND store_id=OLD.store_id AND media_id=OLD.media_id)
 OR EXISTS(SELECT FROM tezroq.categories WHERE organization_id=OLD.organization_id AND store_id=OLD.store_id AND media_id=OLD.media_id)
 OR EXISTS(SELECT FROM tezroq.orders WHERE organization_id=OLD.organization_id AND store_id=OLD.store_id AND OLD.media_id=ANY(media_ids))
 OR EXISTS(SELECT FROM tezroq.payment_attempts WHERE organization_id=OLD.organization_id AND store_id=OLD.store_id AND receipt_id=OLD.media_id)
 OR EXISTS(SELECT FROM tezroq.store_bots WHERE organization_id=OLD.organization_id AND store_id=OLD.store_id AND photo_media=OLD.media_id)
 OR EXISTS(SELECT FROM tezroq.settings_versions WHERE organization_id=OLD.organization_id AND store_id=OLD.store_id
  AND layers->'storefront'->>'logo_media'=OLD.media_id::text) THEN RETURN NULL; END IF;
 UPDATE tezroq.media SET expires_at=clock_timestamp()+interval '1 hour'
 WHERE organization_id=OLD.organization_id AND store_id=OLD.store_id AND id=OLD.media_id;
 RETURN NULL;
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.expire_unused_media FROM PUBLIC,tezroq_api,tezroq_worker;
CREATE TRIGGER unused_media AFTER DELETE OR UPDATE OF media_id ON tezroq.product_media
 FOR EACH ROW EXECUTE FUNCTION tezroq.expire_unused_media();
CREATE TRIGGER unused_media AFTER DELETE OR UPDATE OF media_id ON tezroq.categories
 FOR EACH ROW EXECUTE FUNCTION tezroq.expire_unused_media();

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
  -- An upload counts from its reservation. A lease that ends gives the place back.
  WHEN 'storage_bytes' THEN (SELECT coalesce(sum(m.bytes),0) FROM tezroq.media m WHERE m.organization_id=org AND m.store_id=shop
    AND m.purpose='catalog' AND (m.expires_at IS NULL OR m.expires_at>moment) AND (m.mime IS NOT NULL OR m.uploading_until>moment))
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

-- The orders above the monthly limit that a store can take in one period of 24
-- hours. over_at is the time of the first order above the limit.
-- +goose StatementBegin
CREATE FUNCTION tezroq.plan_order_grace(moment timestamptz) RETURNS TABLE(extra bigint,started_at timestamptz,over_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 org uuid := nullif(current_setting('app.organization_id',true),'')::uuid;
 shop uuid := nullif(current_setting('app.store_id',true),'')::uuid;
 month date := tezroq.plan_month(moment);
 cap bigint := tezroq.plan_limit('orders',moment);
BEGIN
 IF org IS NULL OR shop IS NULL OR cap IS NULL THEN RETURN; END IF;
 extra := CASE WHEN cap=0 THEN 0 WHEN (SELECT p.plan_code FROM tezroq.store_plan(moment) p)='free' THEN 5 ELSE least(cap*5/100,100) END;
 SELECT u.grace_at INTO started_at FROM tezroq.plan_usage u
 WHERE u.organization_id=org AND u.store_id=shop AND u.metric='orders' AND u.period=month;
 SELECT h.created_at INTO over_at FROM tezroq.order_history h
 WHERE h.organization_id=org AND h.store_id=shop AND h.version=1
  AND h.created_at>=month::timestamp AT TIME ZONE 'Asia/Tashkent' AND h.created_at<(month+interval '1 month') AT TIME ZONE 'Asia/Tashkent'
 ORDER BY h.created_at OFFSET cap-(SELECT coalesce(sum(e.delta),0) FROM tezroq.plan_usage_events e
  WHERE e.organization_id=org AND e.store_id=shop AND e.metric='orders' AND e.period=month) LIMIT 1;
 RETURN NEXT;
END $$;
-- +goose StatementEnd

-- A month has one grace. A change of the plan does not start a new one.
-- +goose StatementBegin
CREATE FUNCTION tezroq.start_order_grace() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE moment timestamptz := clock_timestamp();
BEGIN
 IF tezroq.plan_used('orders',moment)>=tezroq.plan_limit('orders',moment) THEN
  INSERT INTO tezroq.plan_usage AS u (organization_id,store_id,metric,period,grace_at)
  VALUES(current_setting('app.organization_id')::uuid,current_setting('app.store_id')::uuid,'orders',tezroq.plan_month(moment),moment)
  ON CONFLICT(organization_id,store_id,metric,period) DO UPDATE SET grace_at=excluded.grace_at WHERE u.grace_at IS NULL;
 END IF;
END $$;
-- +goose StatementEnd

-- One new source counts once. The events of one import have one source.
-- +goose StatementBegin
CREATE FUNCTION tezroq.count_import_rows(source uuid,added bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 org uuid := current_setting('app.organization_id')::uuid;
 shop uuid := current_setting('app.store_id')::uuid;
 month date := tezroq.plan_month(clock_timestamp());
BEGIN
 IF added IS NULL OR added<1 OR added>100 THEN RAISE invalid_parameter_value; END IF;
 INSERT INTO tezroq.plan_usage(organization_id,store_id,metric,period) VALUES(org,shop,'import_rows',month) ON CONFLICT DO NOTHING;
 INSERT INTO tezroq.plan_usage_events(organization_id,store_id,metric,period,kind,source_id,delta)
 VALUES(org,shop,'import_rows',month,'count',source,added);
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.count_import_rows FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.count_import_rows TO tezroq_api;
REVOKE ALL ON FUNCTION tezroq.plan_order_grace,tezroq.start_order_grace FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tezroq.plan_order_grace TO tezroq_api,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.start_order_grace TO tezroq_api;
REVOKE ALL ON FUNCTION tezroq.plan_month,tezroq.plan_access_until,tezroq.store_plan,tezroq.plan_limit,tezroq.plan_used,tezroq.note_plan_refusal FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tezroq.plan_month,tezroq.plan_access_until,tezroq.store_plan,tezroq.plan_limit,tezroq.plan_used TO tezroq_api,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.note_plan_refusal TO tezroq_api;

-- +goose Down
DROP TRIGGER unused_media ON tezroq.categories;
DROP TRIGGER unused_media ON tezroq.product_media;
DROP FUNCTION tezroq.expire_unused_media,tezroq.count_import_rows,tezroq.start_order_grace,tezroq.plan_order_grace;
DROP POLICY unused ON tezroq.media;
DROP POLICY plan_usage ON tezroq.media;
ALTER TABLE tezroq.media DROP COLUMN purpose, DROP COLUMN bytes;
DROP FUNCTION tezroq.note_plan_refusal,tezroq.plan_used,tezroq.plan_limit,tezroq.store_plan,tezroq.plan_access_until,tezroq.plan_month;
