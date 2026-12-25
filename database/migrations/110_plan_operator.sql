-- +goose Up
-- A platform admin needs one more permission for the plans. Only the migration
-- role gives it. A platform admin that returns after a removal does not have it.
ALTER TABLE tezroq.platform_admins ADD COLUMN manages_plans boolean NOT NULL DEFAULT false;
-- +goose StatementBegin
CREATE FUNCTION tezroq.allow_plan_operator(address text,allowed boolean DEFAULT true) RETURNS boolean
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 WITH changed AS (UPDATE tezroq.platform_admins SET manages_plans=allowed
  WHERE revoked_at IS NULL AND user_id=(SELECT id FROM tezroq.users WHERE email=lower(address)) RETURNING 1)
 SELECT EXISTS(SELECT FROM changed)
$$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.remove_platform_admin(address text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE tezroq.platform_admins SET revoked_at=now(),manages_plans=false
 WHERE revoked_at IS NULL AND user_id=(SELECT id FROM tezroq.users WHERE email=lower(address));
$$;
-- +goose StatementEnd

-- True when the authenticated actor of this transaction manages the plans.
CREATE FUNCTION tezroq.plan_operator() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS (SELECT FROM tezroq.platform_admins
 WHERE user_id=nullif(current_setting('app.actor_id',true),'')::uuid AND revoked_at IS NULL AND manages_plans)
$$;

-- Each function below returns done or the name of the refusal. Only
-- platform_plan_change calls them, after its checks and in the context of the store.
-- +goose StatementBegin
CREATE FUNCTION tezroq.plan_decide_request(org uuid,shop uuid,actor uuid,change jsonb) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE r record; target text := change->>'status';
BEGIN
 SELECT status,version,closed_at INTO r FROM tezroq.plan_requests
 WHERE organization_id=org AND store_id=shop AND id=(change->>'id')::uuid FOR UPDATE;
 IF NOT FOUND THEN RETURN 'missing'; END IF;
 IF r.closed_at IS NOT NULL OR r.status=target OR r.version<>(change->>'version')::bigint THEN RETURN 'stale'; END IF;
 UPDATE tezroq.plan_requests SET status=target,version=version+1,decided_by=actor,reason=change->>'reason',
  closed_at=CASE WHEN target='rejected' THEN clock_timestamp() END
 WHERE organization_id=org AND store_id=shop AND id=(change->>'id')::uuid;
 RETURN 'done';
END $$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE FUNCTION tezroq.plan_add_grant(org uuid,shop uuid,actor uuid,change jsonb,idem text,digest bytea) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 moment timestamptz := clock_timestamp();
 first timestamptz := coalesce((change->>'starts_at')::timestamptz,moment);
 last timestamptz := (change->>'ends_at')::timestamptz;
 prior bytea; r record; g record;
BEGIN
 SELECT idempotency_digest INTO prior FROM tezroq.store_plan_grants
 WHERE organization_id=org AND store_id=shop AND idempotency_key=idem;
 IF FOUND THEN RETURN CASE WHEN prior=digest THEN 'repeated' ELSE 'key_reused' END; END IF;
 IF change->>'plan_code'='free' THEN RETURN 'plan_version_unpublished'; END IF;
 -- A plan does not start in the past. Five minutes cover the time of the form.
 IF first<moment-interval '5 minutes' OR last IS NULL OR last<=greatest(first,moment) OR last>moment+interval '2 years' THEN RETURN 'period'; END IF;
 IF change->>'request_id' IS NOT NULL THEN
  SELECT plan_code,version,closed_at INTO r FROM tezroq.plan_requests
  WHERE organization_id=org AND store_id=shop AND id=(change->>'request_id')::uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  IF r.closed_at IS NOT NULL OR r.version<>(change->>'request_version')::bigint THEN RETURN 'stale'; END IF;
  IF r.plan_code<>change->>'plan_code' THEN RETURN 'request_plan'; END IF;
 END IF;
 IF change->>'replaces_id' IS NOT NULL THEN
  SELECT * INTO g FROM tezroq.store_plan_grants
  WHERE organization_id=org AND store_id=shop AND id=(change->>'replaces_id')::uuid AND plan_code<>'free' FOR UPDATE;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  IF g.version<>(change->>'replaces_version')::bigint THEN RETURN 'stale'; END IF;
  UPDATE tezroq.store_plan_grants SET ends_at=least(ends_at,greatest(starts_at,first)),expiry_grace=false,
   change_reason=change->>'reason',version=version+1
  WHERE organization_id=org AND store_id=shop AND id=g.id;
 END IF;
 INSERT INTO tezroq.store_plan_grants(organization_id,store_id,plan_code,plan_version,starts_at,ends_at,trial,source,reason,
  actor_id,request_id,idempotency_key,idempotency_digest)
 VALUES(org,shop,change->>'plan_code',(change->>'plan_version')::integer,first,last,coalesce((change->>'trial')::boolean,false),
  'operator',change->>'reason',actor,(change->>'request_id')::uuid,idem,digest);
 IF change->>'request_id' IS NOT NULL THEN
  UPDATE tezroq.plan_requests SET status='activated',version=version+1,decided_by=actor,closed_at=clock_timestamp()
  WHERE organization_id=org AND store_id=shop AND id=(change->>'request_id')::uuid;
 END IF;
 RETURN 'done';
END $$;
-- +goose StatementEnd
-- A later end is an extension. An earlier end is a schedule without the 72 hours.
-- A missing end stops the plan now.
-- +goose StatementBegin
CREATE FUNCTION tezroq.plan_move_grant(org uuid,shop uuid,change jsonb) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 moment timestamptz := clock_timestamp();
 last timestamptz := (change->>'ends_at')::timestamptz;
 g record;
BEGIN
 SELECT * INTO g FROM tezroq.store_plan_grants
 WHERE organization_id=org AND store_id=shop AND id=(change->>'id')::uuid AND plan_code<>'free' FOR UPDATE;
 IF NOT FOUND THEN RETURN 'missing'; END IF;
 IF g.version<>(change->>'version')::bigint THEN RETURN 'stale'; END IF;
 IF tezroq.plan_access_until(g.plan_code,g.ends_at,g.expiry_grace)<=moment OR g.ends_at=g.starts_at THEN RETURN 'closed'; END IF;
 IF last IS NOT NULL AND (last=g.ends_at OR last<=g.starts_at OR last<=moment OR last>moment+interval '2 years') THEN RETURN 'period'; END IF;
 UPDATE tezroq.store_plan_grants SET ends_at=coalesce(last,least(ends_at,greatest(starts_at,moment))),
  expiry_grace=coalesce(last>ends_at,false),change_reason=change->>'reason',version=version+1
 WHERE organization_id=org AND store_id=shop AND id=g.id;
 RETURN 'done';
END $$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE FUNCTION tezroq.plan_add_override(org uuid,shop uuid,actor uuid,change jsonb,idem text,digest bytea) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 moment timestamptz := clock_timestamp();
 first timestamptz := coalesce((change->>'starts_at')::timestamptz,moment);
 last timestamptz := (change->>'ends_at')::timestamptz;
 prior bytea;
BEGIN
 SELECT idempotency_digest INTO prior FROM tezroq.plan_overrides
 WHERE organization_id=org AND store_id=shop AND idempotency_key=idem;
 IF FOUND THEN RETURN CASE WHEN prior=digest THEN 'repeated' ELSE 'key_reused' END; END IF;
 IF NOT EXISTS(SELECT FROM tezroq.plan_metrics WHERE code=change->>'metric' AND kind='limit') THEN RETURN 'metric'; END IF;
 IF first<moment-interval '5 minutes' OR last IS NULL OR last<=greatest(first,moment) OR last>moment+interval '2 years' THEN RETURN 'period'; END IF;
 INSERT INTO tezroq.plan_overrides(organization_id,store_id,metric,amount,starts_at,ends_at,reason,actor_id,idempotency_key,idempotency_digest)
 VALUES(org,shop,change->>'metric',(change->>'amount')::bigint,first,last,change->>'reason',actor,idem,digest);
 RETURN 'done';
END $$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE FUNCTION tezroq.plan_end_override(org uuid,shop uuid,change jsonb) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE o record;
BEGIN
 SELECT * INTO o FROM tezroq.plan_overrides WHERE organization_id=org AND store_id=shop AND id=(change->>'id')::uuid FOR UPDATE;
 IF NOT FOUND THEN RETURN 'missing'; END IF;
 IF o.version<>(change->>'version')::bigint THEN RETURN 'stale'; END IF;
 IF o.ends_at<=clock_timestamp() THEN RETURN 'closed'; END IF;
 UPDATE tezroq.plan_overrides SET ends_at=greatest(starts_at,clock_timestamp()),change_reason=change->>'reason',version=version+1
 WHERE organization_id=org AND store_id=shop AND id=o.id;
 RETURN 'done';
END $$;
-- +goose StatementEnd

-- Takes one order out of its month after an error of the platform. The order
-- itself does not change. One order has one reversal.
-- +goose StatementBegin
CREATE FUNCTION tezroq.plan_reverse_order(org uuid,shop uuid,actor uuid,change jsonb) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE target uuid := (change->>'id')::uuid; month date;
BEGIN
 SELECT tezroq.plan_month(created_at) INTO month FROM tezroq.order_history
 WHERE organization_id=org AND store_id=shop AND order_id=target AND version=1;
 IF NOT FOUND THEN RETURN 'missing'; END IF;
 IF EXISTS(SELECT FROM tezroq.plan_usage_events WHERE organization_id=org AND store_id=shop AND metric='orders'
  AND kind='reversal' AND source_id=target) THEN RETURN 'repeated'; END IF;
 INSERT INTO tezroq.plan_usage(organization_id,store_id,metric,period) VALUES(org,shop,'orders',month) ON CONFLICT DO NOTHING;
 INSERT INTO tezroq.plan_usage_events(organization_id,store_id,metric,period,kind,source_id,delta,reason,actor_id)
 VALUES(org,shop,'orders',month,'reversal',target,-1,change->>'reason',actor);
 RETURN 'done';
END $$;
-- +goose StatementEnd

-- Changes the plan of one store under its own tenant context. NULL means no store.
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_plan_change(shop uuid,operation text,change jsonb,idem text,digest bytea) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 actor uuid := nullif(current_setting('app.actor_id',true),'')::uuid;
 old_org text := coalesce(current_setting('app.organization_id',true),'');
 old_store text := coalesce(current_setting('app.store_id',true),'');
 org uuid; outcome text; refused text;
BEGIN
 -- The row lock waits for a removal of the operator that runs at the same time.
 PERFORM FROM tezroq.platform_admins WHERE user_id=actor AND revoked_at IS NULL AND manages_plans FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT organization_id INTO org FROM tezroq.stores WHERE id=shop;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM set_config('app.organization_id',org::text,true),set_config('app.store_id',shop::text,true);
 -- Changes of one store wait here, so a repeated key sees the first result.
 PERFORM pg_advisory_xact_lock(hashtextextended(org::text||'/'||shop::text||'/plan/operator',0));
 BEGIN
  outcome := CASE operation
   WHEN 'request' THEN tezroq.plan_decide_request(org,shop,actor,change)
   WHEN 'grant' THEN tezroq.plan_add_grant(org,shop,actor,change,idem,digest)
   WHEN 'move' THEN tezroq.plan_move_grant(org,shop,change)
   WHEN 'override' THEN tezroq.plan_add_override(org,shop,actor,change,idem,digest)
   WHEN 'override_end' THEN tezroq.plan_end_override(org,shop,change)
   WHEN 'order_reversal' THEN tezroq.plan_reverse_order(org,shop,actor,change)
  END;
  IF outcome IS NULL THEN RAISE invalid_parameter_value; END IF;
 EXCEPTION
  WHEN exclusion_violation THEN outcome := 'overlap';
  WHEN check_violation THEN
   GET STACKED DIAGNOSTICS refused = CONSTRAINT_NAME;
   IF refused NOT IN ('plan_version_unpublished','plan_ceiling') THEN RAISE; END IF;
   outcome := refused;
 END;
 PERFORM set_config('app.organization_id',old_org,true),set_config('app.store_id',old_store,true);
 RETURN outcome;
END $$;
-- +goose StatementEnd

-- The plan, the usage and the history of one store. The limits are the limits at
-- the moment, so a preview can show the limits of a future plan. The contact is
-- only in platform_plan_request.
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_store_plan(shop uuid,at timestamptz DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 old_org text := coalesce(current_setting('app.organization_id',true),'');
 old_store text := coalesce(current_setting('app.store_id',true),'');
 moment timestamptz := clock_timestamp();
 org uuid; out jsonb;
BEGIN
 IF NOT tezroq.plan_operator() THEN RAISE insufficient_privilege; END IF;
 SELECT organization_id INTO org FROM tezroq.stores WHERE id=shop;
 IF NOT FOUND THEN RETURN NULL; END IF;
 at := greatest(at,moment);
 PERFORM set_config('app.organization_id',org::text,true),set_config('app.store_id',shop::text,true);
 SELECT jsonb_build_object('store_id',shop,'at',at,
  'plan',(SELECT jsonb_build_object('code',p.plan_code,'version',p.plan_version,'grant_id',p.grant_id,'starts_at',g.starts_at,'ends_at',g.ends_at,
    'access_until',tezroq.plan_access_until(g.plan_code,g.ends_at,g.expiry_grace),'trial',coalesce(g.trial,false))
   FROM tezroq.store_plan(at) p LEFT JOIN tezroq.store_plan_grants g ON g.organization_id=org AND g.store_id=shop AND g.id=p.grant_id),
  'usage',(SELECT jsonb_agg(jsonb_build_object('metric',m.code,'limit',tezroq.plan_limit(m.code,at),'monthly',m.monthly,
    'used',CASE WHEN m.code NOT IN ('product_images','import_job_rows') THEN tezroq.plan_used(m.code,moment) END,'ceiling',m.ceiling) ORDER BY m.code)
   FROM tezroq.plan_metrics m WHERE m.kind='limit'),
  'order_grace',(SELECT jsonb_build_object('extra',o.extra,'started_at',o.started_at,'ends_at',o.started_at+interval '24 hours')
   FROM tezroq.plan_order_grace(moment) o),
  'grants',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC,x.id) FROM (
   SELECT g.id,g.plan_code,g.plan_version,g.starts_at,g.ends_at,tezroq.plan_access_until(g.plan_code,g.ends_at,g.expiry_grace) AS access_until,
    g.trial,g.source,g.reason,g.change_reason,coalesce(u.email,'') AS actor,g.request_id,g.version,g.created_at
   FROM tezroq.store_plan_grants g LEFT JOIN tezroq.users u ON u.id=g.actor_id
   WHERE g.organization_id=org AND g.store_id=shop ORDER BY g.created_at DESC,g.id LIMIT 50) x),'[]'),
  'overrides',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC,x.id) FROM (
   SELECT o.id,o.metric,o.amount,o.starts_at,o.ends_at,o.reason,o.change_reason,coalesce(u.email,'') AS actor,o.version,o.created_at
   FROM tezroq.plan_overrides o LEFT JOIN tezroq.users u ON u.id=o.actor_id
   WHERE o.organization_id=org AND o.store_id=shop ORDER BY o.created_at DESC,o.id LIMIT 50) x),'[]'),
  'requests',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC,x.id) FROM (
   SELECT r.id,r.plan_code,r.plan_version,r.status,r.reason,coalesce(u.email,'') AS decided_by,r.version,r.created_at,r.closed_at
   FROM tezroq.plan_requests r LEFT JOIN tezroq.users u ON u.id=r.decided_by
   WHERE r.organization_id=org AND r.store_id=shop ORDER BY r.created_at DESC,r.id LIMIT 50) x),'[]'),
  'audit',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC,x.id) FROM (
   SELECT a.id,a.action,a.resource,a.resource_id,a.diff,coalesce(u.email,'') AS actor,a.created_at
   FROM tezroq.audit_log a LEFT JOIN tezroq.users u ON u.id=a.actor_id
   WHERE a.organization_id=org AND a.store_id=shop AND a.resource IN ('store_plan_grants','plan_overrides','plan_requests','plan_usage_events')
   ORDER BY a.created_at DESC,a.id LIMIT 50) x),'[]')) INTO out;
 PERFORM set_config('app.organization_id',old_org,true),set_config('app.store_id',old_store,true);
 RETURN out;
END $$;
-- +goose StatementEnd

REVOKE ALL ON FUNCTION tezroq.allow_plan_operator,tezroq.plan_decide_request,tezroq.plan_add_grant,tezroq.plan_move_grant,
 tezroq.plan_add_override,tezroq.plan_end_override,tezroq.plan_reverse_order FROM PUBLIC,tezroq_api,tezroq_worker;
REVOKE ALL ON FUNCTION tezroq.plan_operator,tezroq.platform_plan_change,tezroq.platform_store_plan FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.plan_operator,tezroq.platform_plan_change,tezroq.platform_store_plan TO tezroq_api;

-- +goose Down
DROP FUNCTION tezroq.platform_store_plan,tezroq.platform_plan_change,tezroq.plan_reverse_order,tezroq.plan_end_override,tezroq.plan_add_override,
 tezroq.plan_move_grant,tezroq.plan_add_grant,tezroq.plan_decide_request,tezroq.plan_operator,tezroq.allow_plan_operator;
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.remove_platform_admin(address text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE tezroq.platform_admins SET revoked_at=now()
 WHERE revoked_at IS NULL AND user_id=(SELECT id FROM tezroq.users WHERE email=lower(address));
$$;
-- +goose StatementEnd
ALTER TABLE tezroq.platform_admins DROP COLUMN manages_plans;
