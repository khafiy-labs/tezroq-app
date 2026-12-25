-- +goose Up
-- The plan of each store at the moment. It has the same order as store_plan,
-- which reads one store from the tenant context.
CREATE FUNCTION tezroq.store_plans(moment timestamptz)
RETURNS TABLE(organization_id uuid,store_id uuid,grant_id uuid,plan_code text,plan_version integer,trial boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT ON (g.organization_id,g.store_id) g.organization_id,g.store_id,g.id,g.plan_code,g.plan_version,g.trial
 FROM tezroq.store_plan_grants g
 WHERE g.starts_at<=moment AND (g.ends_at IS NULL
  OR g.ends_at>g.starts_at AND moment<tezroq.plan_access_until(g.plan_code,g.ends_at,g.expiry_grace))
 ORDER BY g.organization_id,g.store_id,CASE WHEN g.plan_code='free' THEN 2 WHEN moment<g.ends_at THEN 0 ELSE 1 END,g.starts_at DESC
$$;

CREATE FUNCTION tezroq.plan_values(plan text,number integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce(jsonb_object_agg(metric,coalesce(to_jsonb(amount),to_jsonb(enabled))),'{}')
 FROM tezroq.plan_entitlements WHERE plan_code=plan AND plan_version=number
$$;
-- A draft has no version column, so its content is its revision.
CREATE FUNCTION tezroq.plan_revision(v tezroq.plan_versions) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT md5(concat_ws('/',v.version,v.price_minor,tezroq.plan_values(v.plan_code,v.version)))
$$;

-- Each plan with its versions and the draft. The last version is first.
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_plan_catalog() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT tezroq.plan_operator() THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH used AS (SELECT plan_code,plan_version,count(*) AS stores FROM tezroq.store_plans(clock_timestamp()) GROUP BY 1,2)
  SELECT jsonb_build_object(
   'metrics',(SELECT jsonb_agg(jsonb_build_object('code',code,'kind',kind,'monthly',monthly,'ceiling',ceiling) ORDER BY code) FROM tezroq.plan_metrics),
   'plans',(SELECT jsonb_agg(jsonb_build_object('code',p.code,'name_uz',p.name_uz,'name_ru',p.name_ru,
     'versions',(SELECT jsonb_agg(jsonb_build_object('version',v.version,'price_minor',v.price_minor,'currency',v.currency,
       'limits',tezroq.plan_values(v.plan_code,v.version),'stores',coalesce(s.stores,0),
       'revision',CASE WHEN v.published_at IS NULL THEN tezroq.plan_revision(v) END,
       'created_at',v.created_at,'created_by',coalesce(a.email,''),'published_at',v.published_at,'published_by',coalesce(b.email,''))
       ORDER BY v.version DESC)
      FROM tezroq.plan_versions v LEFT JOIN used s ON s.plan_code=v.plan_code AND s.plan_version=v.version
      LEFT JOIN tezroq.users a ON a.id=v.created_by LEFT JOIN tezroq.users b ON b.id=v.published_by
      WHERE v.plan_code=p.code)) ORDER BY p.rank) FROM tezroq.plans p)));
END $$;
-- +goose StatementEnd

-- Saves or publishes the only draft of a plan. The answer is done or the name of
-- the refusal. A published version does not change, and no store moves to it.
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_plan_draft(plan text,seen text,price bigint,limits jsonb,publish boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 actor uuid := nullif(current_setting('app.actor_id',true),'')::uuid;
 draft tezroq.plan_versions; number integer; wrong text;
BEGIN
 -- The row lock waits for a removal of the operator that runs at the same time.
 PERFORM FROM tezroq.platform_admins WHERE user_id=actor AND revoked_at IS NULL AND manages_plans FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 -- Changes of one plan wait here, so a plan cannot get two drafts.
 PERFORM FROM tezroq.plans WHERE code=plan FOR NO KEY UPDATE;
 IF NOT FOUND THEN RETURN 'missing'; END IF;
 SELECT * INTO draft FROM tezroq.plan_versions WHERE plan_code=plan AND published_at IS NULL;
 IF (CASE WHEN FOUND THEN tezroq.plan_revision(draft) END) IS DISTINCT FROM seen THEN RETURN 'stale'; END IF;
 IF publish THEN
  IF seen IS NULL THEN RETURN 'missing'; END IF;
  UPDATE tezroq.plan_versions SET published_at=clock_timestamp(),published_by=actor WHERE plan_code=plan AND version=draft.version;
  RETURN 'done';
 END IF;
 IF price IS NULL OR price<0 OR price>10000000000 OR plan='free' AND price<>0 THEN RETURN 'price'; END IF;
 -- Each metric needs a value of its kind, and an unknown metric is an error.
 SELECT 'limit:'||coalesce(m.code,'') INTO wrong FROM tezroq.plan_metrics m FULL JOIN jsonb_each(limits) e ON e.key=m.code
 WHERE CASE WHEN m.code IS NULL OR e.key IS NULL THEN true
  WHEN m.kind='feature' THEN jsonb_typeof(e.value)<>'boolean'
  WHEN jsonb_typeof(e.value)<>'number' THEN true
  ELSE (e.value #>> '{}')::numeric NOT BETWEEN 0 AND m.ceiling OR (e.value #>> '{}')::numeric<>trunc((e.value #>> '{}')::numeric) END
 ORDER BY m.code LIMIT 1;
 IF FOUND THEN RETURN wrong; END IF;
 IF seen IS NULL THEN
  SELECT coalesce(max(version),0)+1 INTO number FROM tezroq.plan_versions WHERE plan_code=plan;
  INSERT INTO tezroq.plan_versions(plan_code,version,price_minor,created_by) VALUES(plan,number,price,actor);
 ELSE
  number := draft.version;
  UPDATE tezroq.plan_versions SET price_minor=price,created_by=actor,created_at=clock_timestamp() WHERE plan_code=plan AND version=number;
  DELETE FROM tezroq.plan_entitlements WHERE plan_code=plan AND plan_version=number;
 END IF;
 INSERT INTO tezroq.plan_entitlements(plan_code,plan_version,metric,kind,amount,enabled)
 SELECT plan,number,m.code,m.kind,CASE WHEN m.kind='limit' THEN (e.value #>> '{}')::numeric::bigint END,
  CASE WHEN m.kind='feature' THEN (e.value #>> '{}')::boolean END
 FROM tezroq.plan_metrics m JOIN jsonb_each(limits) e ON e.key=m.code;
 RETURN 'done';
END $$;
-- +goose StatementEnd

-- The requests of all stores, the last request first. The list has no contact.
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_plan_requests(state text,first date,last date,after_id uuid,page integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE since timestamptz;
BEGIN
 IF NOT tezroq.plan_operator() THEN RAISE insufficient_privilege; END IF;
 IF after_id IS NOT NULL THEN
  SELECT created_at INTO since FROM tezroq.plan_requests WHERE id=after_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
 END IF;
 RETURN (WITH found AS (
  SELECT r.* FROM tezroq.plan_requests r
  WHERE CASE state WHEN 'open' THEN r.closed_at IS NULL WHEN 'all' THEN true ELSE r.status=state END
  AND (first IS NULL OR r.created_at>=first::timestamp AT TIME ZONE 'Asia/Tashkent')
  AND (last IS NULL OR r.created_at<(last+1)::timestamp AT TIME ZONE 'Asia/Tashkent')
  AND (after_id IS NULL OR (r.created_at,r.id)<(since,after_id))
  ORDER BY r.created_at DESC,r.id DESC LIMIT page+1
 ), shown AS (SELECT * FROM found ORDER BY created_at DESC,id DESC LIMIT page)
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('id',r.id,'store_id',r.store_id,'store_name',s.name,
   'status',r.status,'plan_code',r.plan_code,'plan_version',r.plan_version,'current_plan',p.plan_code,
   'contact_kind',r.contact_kind,'contact_verified',r.contact_verified,'version',r.version,'created_at',r.created_at,'closed_at',r.closed_at)
   ORDER BY r.created_at DESC,r.id DESC),'[]'),
  'next_cursor',CASE WHEN (SELECT count(*) FROM found)>page THEN (SELECT id FROM shown ORDER BY created_at,id LIMIT 1) END)
 FROM shown r JOIN tezroq.stores s ON (s.organization_id,s.id)=(r.organization_id,r.store_id)
 LEFT JOIN tezroq.store_plans(clock_timestamp()) p ON (p.organization_id,p.store_id)=(r.organization_id,r.store_id));
END $$;
-- +goose StatementEnd

-- One request with the contact and the note for the operator.
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_plan_request(request uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT tezroq.plan_operator() THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT jsonb_build_object('id',r.id,'store_id',r.store_id,'store_name',s.name,'status',r.status,
   'plan_code',r.plan_code,'plan_version',r.plan_version,'current_plan',p.plan_code,'requester',coalesce(u.email,u.name,''),
   'contact_kind',r.contact_kind,'contact',r.contact,'contact_verified',r.contact_verified,'note',r.note,
   'reason',r.reason,'decided_by',coalesce(d.email,''),'version',r.version,'created_at',r.created_at,'closed_at',r.closed_at)
  FROM tezroq.plan_requests r JOIN tezroq.stores s ON (s.organization_id,s.id)=(r.organization_id,r.store_id)
  LEFT JOIN tezroq.store_plans(clock_timestamp()) p ON (p.organization_id,p.store_id)=(r.organization_id,r.store_id)
  LEFT JOIN tezroq.users u ON u.id=r.requester_id LEFT JOIN tezroq.users d ON d.id=r.decided_by
  WHERE r.id=request);
END $$;
-- +goose StatementEnd

REVOKE ALL ON FUNCTION tezroq.store_plans,tezroq.plan_values,tezroq.plan_revision FROM PUBLIC,tezroq_api,tezroq_worker;
REVOKE ALL ON FUNCTION tezroq.platform_plan_catalog,tezroq.platform_plan_draft,tezroq.platform_plan_requests,tezroq.platform_plan_request
 FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.platform_plan_catalog,tezroq.platform_plan_draft,tezroq.platform_plan_requests,tezroq.platform_plan_request
 TO tezroq_api;

-- +goose Down
DROP FUNCTION tezroq.platform_plan_request,tezroq.platform_plan_requests,tezroq.platform_plan_draft,tezroq.platform_plan_catalog,
 tezroq.plan_revision,tezroq.plan_values,tezroq.store_plans;
