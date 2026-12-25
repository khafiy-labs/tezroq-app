-- +goose Up
-- Each row is one notice to the owners of a store. The unique key stops a second
-- notice about the same limit or the same end. No runtime role reads the table.
CREATE TABLE tezroq.plan_notices (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('usage','expiry')),
 subject text NOT NULL,
 level smallint NOT NULL CHECK(level BETWEEN -1 AND 100),
 metric text REFERENCES tezroq.plan_metrics,
 used bigint,
 amount bigint,
 grant_id uuid,
 ends_at timestamptz,
 access_until timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,store_id,id),
 UNIQUE(organization_id,store_id,kind,subject,level),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 FOREIGN KEY(organization_id,store_id,grant_id) REFERENCES tezroq.store_plan_grants,
 CHECK((kind='usage')=(metric IS NOT NULL AND used IS NOT NULL AND amount IS NOT NULL)),
 CHECK((kind='expiry')=(grant_id IS NOT NULL AND ends_at IS NOT NULL AND access_until IS NOT NULL))
);
COMMENT ON COLUMN tezroq.plan_notices.id IS 'Also the identifier of the event in the outbox';
COMMENT ON COLUMN tezroq.plan_notices.level IS 'Percent of a limit, or the days before an end. 0 is the end and -1 is the end of the access';
REVOKE ALL ON tezroq.plan_notices FROM PUBLIC,tezroq_api,tezroq_worker;
ALTER TABLE tezroq.plan_notices ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY definer ON tezroq.plan_notices TO tezroq_migrate USING(true);

-- The stores that can need a notice now.
CREATE FUNCTION tezroq.plan_notice_stores() RETURNS TABLE(organization_id uuid,store_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.organization_id,s.id FROM tezroq.stores s
 WHERE s.suspended_at IS NULL AND (EXISTS(SELECT FROM tezroq.plan_rollout WHERE mode='enforce')
  OR EXISTS(SELECT FROM tezroq.store_plan_grants g WHERE g.organization_id=s.organization_id AND g.store_id=s.id AND g.plan_code<>'free'
   AND g.ends_at BETWEEN now()-interval '10 days' AND now()+interval '7 days'))
 ORDER BY s.id
$$;

-- Adds the notices that one store needs now. The state comes from the clock and
-- the tables, so a late pass sends the present state and not each missed step.
-- +goose StatementBegin
CREATE FUNCTION tezroq.note_plan_state(org uuid,shop uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 old_org text := coalesce(current_setting('app.organization_id',true),'');
 old_store text := coalesce(current_setting('app.store_id',true),'');
 moment timestamptz := clock_timestamp();
 m text; cap bigint; n bigint; stage integer; g record; topic text; added uuid; total integer := 0;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(org::text||'/'||shop::text||'/plan/notices',0));
 PERFORM set_config('app.organization_id',org::text,true),set_config('app.store_id',shop::text,true);
 -- A limit that stops nothing needs no notice.
 FOR m IN SELECT r.metric FROM tezroq.plan_rollout r WHERE r.mode='enforce' AND r.metric NOT IN ('product_images','import_job_rows') ORDER BY 1 LOOP
  cap := tezroq.plan_limit(m,moment);
  n := tezroq.plan_used(m,moment);
  stage := CASE WHEN cap>0 THEN CASE WHEN n>=cap THEN 100 WHEN n*100>=cap*90 THEN 90 WHEN n*100>=cap*70 THEN 70 END END;
  topic := m||'/'||tezroq.plan_month(moment)||'/'||cap;
  CONTINUE WHEN stage IS NULL OR EXISTS(SELECT FROM tezroq.plan_notices p WHERE p.organization_id=org AND p.store_id=shop
   AND p.kind='usage' AND p.subject=topic AND p.level>=stage);
  INSERT INTO tezroq.plan_notices(organization_id,store_id,kind,subject,level,metric,used,amount)
  VALUES(org,shop,'usage',topic,stage,m,n,cap) RETURNING id INTO added;
  INSERT INTO tezroq.outbox(id,organization_id,store_id,kind) VALUES(added,org,shop,'plan.notice.v1');
  total := total+1;
 END LOOP;
 -- A next paid plan that starts before the access ends makes the notice useless.
 FOR g IN SELECT p.* FROM (SELECT id,starts_at,ends_at,tezroq.plan_access_until(plan_code,ends_at,expiry_grace) AS access_until
   FROM tezroq.store_plan_grants WHERE organization_id=org AND store_id=shop AND plan_code<>'free' AND ends_at>starts_at) p
  WHERE p.starts_at<=moment AND p.ends_at<=moment+interval '7 days' AND p.access_until>moment-interval '7 days'
  AND NOT EXISTS(SELECT FROM tezroq.store_plan_grants x WHERE x.organization_id=org AND x.store_id=shop AND x.plan_code<>'free'
   AND x.id<>p.id AND x.ends_at>x.starts_at AND x.starts_at<=p.access_until AND x.ends_at>p.ends_at) LOOP
  stage := CASE WHEN g.access_until<=moment THEN -1 WHEN g.ends_at<=moment THEN 0 WHEN g.ends_at<=moment+interval '1 day' THEN 1
   WHEN g.ends_at<=moment+interval '3 days' THEN 3 ELSE 7 END;
  topic := g.id||'/'||extract(epoch FROM g.ends_at);
  -- The owner of a short plan gets no notice before the plan had this many days.
  CONTINUE WHEN stage>0 AND g.starts_at>g.ends_at-make_interval(days=>stage) OR EXISTS(SELECT FROM tezroq.plan_notices p
   WHERE p.organization_id=org AND p.store_id=shop AND p.kind='expiry' AND p.subject=topic AND p.level<=stage);
  INSERT INTO tezroq.plan_notices(organization_id,store_id,kind,subject,level,grant_id,ends_at,access_until)
  VALUES(org,shop,'expiry',topic,stage,g.id,g.ends_at,g.access_until) RETURNING id INTO added;
  INSERT INTO tezroq.outbox(id,organization_id,store_id,kind) VALUES(added,org,shop,'plan.notice.v1');
  total := total+1;
 END LOOP;
 PERFORM set_config('app.organization_id',old_org,true),set_config('app.store_id',old_store,true);
 RETURN total;
END $$;
-- +goose StatementEnd

-- The content of a plan event. It is empty if the notice is not true any more:
-- a closed request, another end of the plan, or a usage of two days ago.
CREATE FUNCTION tezroq.plan_notice(event uuid)
RETURNS TABLE(kind text,store_name text,plan_uz text,plan_ru text,level integer,metric text,used bigint,amount bigint,extra bigint,ends_at timestamptz,access_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'request',s.name,p.name_uz,p.name_ru,0,NULL,NULL::bigint,NULL::bigint,NULL::bigint,NULL::timestamptz,NULL::timestamptz
 FROM tezroq.outbox o JOIN tezroq.stores s ON s.organization_id=o.organization_id AND s.id=o.store_id
 JOIN tezroq.plan_requests r ON r.organization_id=o.organization_id AND r.store_id=o.store_id AND r.closed_at IS NULL
 JOIN tezroq.plans p ON p.code=r.plan_code WHERE o.id=event AND o.kind='plan.request_submitted.v1'
 UNION ALL
 SELECT n.kind,s.name,p.name_uz,p.name_ru,n.level,n.metric,n.used,n.amount,
  CASE WHEN n.metric='orders' THEN (SELECT x.extra FROM tezroq.plan_order_grace(n.created_at) x) END,n.ends_at,n.access_until
 FROM tezroq.outbox o JOIN tezroq.plan_notices n ON n.organization_id=o.organization_id AND n.store_id=o.store_id AND n.id=o.id
 JOIN tezroq.stores s ON s.organization_id=o.organization_id AND s.id=o.store_id
 LEFT JOIN tezroq.store_plan_grants g ON g.organization_id=n.organization_id AND g.store_id=n.store_id AND g.id=n.grant_id
 LEFT JOIN tezroq.plans p ON p.code=g.plan_code
 WHERE o.id=event AND o.kind='plan.notice.v1'
  AND (n.kind='usage' AND n.created_at>now()-interval '2 days' OR n.kind='expiry' AND g.ends_at=n.ends_at)
$$;

-- The people that must still get a plan event. An owner gets it at the verified
-- email of the account, except after a choice of another channel. A request goes
-- only to the plan operators. The roles are the roles at the time of delivery.
CREATE FUNCTION tezroq.plan_notice_targets(event uuid)
RETURNS TABLE(user_id uuid,locale text,channel text,address text,chat_id bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH people AS (
  SELECT u.id,coalesce(f.locale,s.locale) AS locale,coalesce(f.telegram,false) AS telegram,f.chat_id,CASE WHEN coalesce(f.email,true) THEN u.email END AS address
  FROM tezroq.outbox o JOIN tezroq.stores s ON s.organization_id=o.organization_id AND s.id=o.store_id
  JOIN tezroq.memberships m ON m.organization_id=o.organization_id AND m.store_id=o.store_id AND m.role='owner' AND m.blocked_at IS NULL
  JOIN tezroq.users u ON u.id=m.user_id
  LEFT JOIN tezroq.notification_preferences f ON f.organization_id=o.organization_id AND f.store_id=o.store_id AND f.user_id=m.user_id
  WHERE o.id=event AND o.kind='plan.notice.v1'
  UNION ALL
  SELECT u.id,'uz-Latn',false,NULL,u.email FROM tezroq.outbox o
  CROSS JOIN tezroq.platform_admins a JOIN tezroq.users u ON u.id=a.user_id
  WHERE o.id=event AND o.kind='plan.request_submitted.v1' AND a.revoked_at IS NULL AND a.manages_plans
 )
 SELECT p.id,p.locale,c.channel,coalesce(p.address,''),coalesce(p.chat_id,0) FROM people p CROSS JOIN (VALUES('telegram'),('email')) c(channel)
 WHERE CASE c.channel WHEN 'telegram' THEN p.telegram AND p.chat_id IS NOT NULL ELSE p.address IS NOT NULL END
 AND NOT EXISTS(SELECT FROM tezroq.deliveries_log d WHERE d.event_id=event AND d.user_id=p.id AND d.channel=c.channel)
 ORDER BY c.channel DESC,p.id
$$;

-- Deletes the contact and the note 180 days after the end of a request. The
-- status, the plan and the audit log stay.
CREATE FUNCTION tezroq.expire_plan_contacts() RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH old AS (DELETE FROM tezroq.plan_notices WHERE created_at<now()-interval '180 days'),
 cleared AS (UPDATE tezroq.plan_requests SET contact=NULL,note=NULL
  WHERE closed_at<now()-interval '180 days' AND (contact IS NOT NULL OR note IS NOT NULL) RETURNING 1)
 SELECT count(*) FROM cleared
$$;

-- Counts for the monitoring without a store. drift is a record that no source
-- explains: a correction without an order, or a store without the Free plan.
CREATE FUNCTION tezroq.plan_health(OUT drift bigint,OUT refusals bigint,OUT open_requests bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (SELECT count(*) FROM tezroq.plan_usage_events e WHERE e.kind='reversal' AND NOT EXISTS(SELECT FROM tezroq.order_history h
   WHERE h.organization_id=e.organization_id AND h.store_id=e.store_id AND h.order_id=e.source_id AND h.version=1 AND tezroq.plan_month(h.created_at)=e.period))
  +(SELECT count(*) FROM tezroq.stores s WHERE NOT EXISTS(SELECT FROM tezroq.store_plan_grants g
   WHERE g.organization_id=s.organization_id AND g.store_id=s.id AND g.plan_code='free' AND g.ends_at IS NULL)),
 (SELECT coalesce(sum(shadow_refused),0)::bigint FROM tezroq.plan_usage WHERE period=tezroq.plan_month(now())),
 (SELECT count(*) FROM tezroq.plan_requests WHERE closed_at IS NULL)
$$;

-- The numbers of the rollout for the operator. nominal_minor is the list price of
-- the paid grants. It is no revenue, because the platform collects no payment.
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_plan_stats() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE moment timestamptz := clock_timestamp();
BEGIN
 IF NOT tezroq.plan_operator() THEN RAISE insufficient_privilege; END IF;
 RETURN (WITH used AS (
   SELECT p.plan_code,p.trial,v.price_minor,p.plan_code<>'free' AND NOT p.trial AND g.ends_at>moment AS paid
   FROM tezroq.store_plans(moment) p JOIN tezroq.plan_versions v ON v.plan_code=p.plan_code AND v.version=p.plan_version
   JOIN tezroq.store_plan_grants g ON g.organization_id=p.organization_id AND g.store_id=p.store_id AND g.id=p.grant_id)
  SELECT jsonb_build_object('at',moment,
   'plans',(SELECT jsonb_agg(jsonb_build_object('code',n.code,'stores',u.stores,'trials',u.trials,'granted',u.granted,'nominal_minor',u.nominal) ORDER BY n.rank)
    FROM tezroq.plans n CROSS JOIN LATERAL (SELECT count(*) AS stores,count(*) FILTER (WHERE trial) AS trials,count(*) FILTER (WHERE paid) AS granted,
     coalesce(sum(price_minor) FILTER (WHERE paid),0)::bigint AS nominal FROM used WHERE plan_code=n.code) u),
   'limits',(SELECT jsonb_agg(jsonb_build_object('metric',m.code,'mode',coalesce(r.mode,'off'),
     'refused',(SELECT coalesce(sum(shadow_refused),0) FROM tezroq.plan_usage x WHERE x.metric=m.code AND x.period=tezroq.plan_month(moment))) ORDER BY m.code)
    FROM tezroq.plan_metrics m LEFT JOIN tezroq.plan_rollout r ON r.metric=m.code WHERE m.kind='limit'),
   'open_requests',(SELECT count(*) FROM tezroq.plan_requests WHERE closed_at IS NULL),
   'waiting_since',(SELECT min(created_at) FROM tezroq.plan_requests WHERE status='submitted'),
   'support_minutes',(SELECT coalesce(ceil(sum(extract(epoch FROM least(coalesce(closed_at,expires_at),moment)-opened_at))/60),0)
    FROM tezroq.support_access WHERE opened_at>moment-interval '30 days'),
   'drift',(SELECT drift FROM tezroq.plan_health()),
   'files_without_size',(SELECT count(*) FROM tezroq.media WHERE purpose='catalog' AND mime IS NOT NULL AND bytes IS NULL AND expires_at IS NULL)));
END $$;
-- +goose StatementEnd

REVOKE ALL ON FUNCTION tezroq.plan_notice_stores,tezroq.note_plan_state,tezroq.plan_notice,tezroq.plan_notice_targets,tezroq.expire_plan_contacts
 FROM PUBLIC,tezroq_api;
GRANT EXECUTE ON FUNCTION tezroq.plan_notice_stores,tezroq.note_plan_state,tezroq.plan_notice,tezroq.plan_notice_targets,tezroq.expire_plan_contacts
 TO tezroq_worker;
REVOKE ALL ON FUNCTION tezroq.plan_health FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tezroq.plan_health TO tezroq_api,tezroq_worker;
REVOKE ALL ON FUNCTION tezroq.platform_plan_stats FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.platform_plan_stats TO tezroq_api;

-- +goose Down
DROP FUNCTION tezroq.platform_plan_stats,tezroq.plan_health,tezroq.expire_plan_contacts,tezroq.plan_notice_targets,tezroq.plan_notice,
 tezroq.note_plan_state,tezroq.plan_notice_stores;
DROP TABLE tezroq.plan_notices;
