-- +goose Up
-- Store plans of docs/adr/ADR-002.md. This migration changes no limit in use.
-- A constraint must compare a store identifier and a period together.
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA tezroq;

CREATE TABLE tezroq.plans (
 code text PRIMARY KEY CHECK(code ~ '^[a-z][a-z0-9_]{1,31}$'),
 rank smallint NOT NULL UNIQUE,
 name_uz text NOT NULL CHECK(length(name_uz) BETWEEN 1 AND 60),
 name_ru text NOT NULL CHECK(length(name_ru) BETWEEN 1 AND 60)
);
-- The ceiling is a security limit. No plan and no override can exceed it.
CREATE TABLE tezroq.plan_metrics (
 code text PRIMARY KEY CHECK(code ~ '^[a-z][a-z0-9_]{1,31}$'),
 kind text NOT NULL CHECK(kind IN ('limit','feature')),
 monthly boolean NOT NULL DEFAULT false,
 ceiling bigint CHECK(ceiling>0),
 UNIQUE(code,kind),
 CHECK((kind='limit')=(ceiling IS NOT NULL)),
 CHECK(kind='limit' OR NOT monthly)
);
CREATE TABLE tezroq.plan_versions (
 plan_code text NOT NULL REFERENCES tezroq.plans,
 version integer NOT NULL CHECK(version>0),
 price_minor bigint NOT NULL CHECK(price_minor>=0),
 currency text NOT NULL DEFAULT 'UZS' CHECK(currency='UZS'),
 created_at timestamptz NOT NULL DEFAULT now(),
 created_by uuid REFERENCES tezroq.users,
 published_at timestamptz,
 published_by uuid REFERENCES tezroq.users,
 PRIMARY KEY(plan_code,version),
 CHECK(plan_code<>'free' OR price_minor=0),
 CHECK(published_by IS NULL OR published_at IS NOT NULL)
);
COMMENT ON COLUMN tezroq.plan_versions.price_minor IS 'Information for one month. The platform collects no payment';
CREATE TABLE tezroq.plan_entitlements (
 plan_code text NOT NULL,
 plan_version integer NOT NULL,
 metric text NOT NULL,
 kind text NOT NULL,
 amount bigint CHECK(amount>=0),
 enabled boolean,
 PRIMARY KEY(plan_code,plan_version,metric),
 FOREIGN KEY(plan_code,plan_version) REFERENCES tezroq.plan_versions,
 FOREIGN KEY(metric,kind) REFERENCES tezroq.plan_metrics(code,kind),
 CHECK((kind='limit')=(amount IS NOT NULL)),
 CHECK((kind='feature')=(enabled IS NOT NULL))
);

CREATE TABLE tezroq.plan_requests (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 plan_code text NOT NULL CHECK(plan_code<>'free'),
 -- The version that the owner saw.
 plan_version integer NOT NULL,
 status text NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','contacting','activated','rejected','cancelled')),
 requester_id uuid NOT NULL REFERENCES tezroq.users,
 contact_kind text NOT NULL CHECK(contact_kind IN ('telegram','phone','email')),
 contact text CHECK(length(contact) BETWEEN 3 AND 254),
 contact_verified boolean NOT NULL DEFAULT false,
 note text CHECK(length(note) BETWEEN 1 AND 1000),
 consent_version text NOT NULL CHECK(consent_version<>''),
 consent_at timestamptz NOT NULL DEFAULT now(),
 request_key text NOT NULL CHECK(length(request_key) BETWEEN 1 AND 128),
 request_digest bytea NOT NULL CHECK(length(request_digest)=32),
 version bigint NOT NULL DEFAULT 1 CHECK(version>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 closed_at timestamptz,
 -- The reason and the operator are internal. The API role cannot read them.
 reason text CHECK(length(btrim(reason)) BETWEEN 1 AND 500),
 decided_by uuid REFERENCES tezroq.users,
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 FOREIGN KEY(plan_code,plan_version) REFERENCES tezroq.plan_versions,
 UNIQUE(organization_id,store_id,request_key),
 CHECK(status<>'rejected' OR reason IS NOT NULL),
 CHECK(status NOT IN ('contacting','activated','rejected') OR decided_by IS NOT NULL),
 CHECK((status IN ('activated','rejected','cancelled'))=(closed_at IS NOT NULL)),
 -- Retention clears the contact of a closed request only.
 CHECK(contact IS NOT NULL OR closed_at IS NOT NULL),
 -- A store has one open request at a time.
 EXCLUDE USING btree (organization_id WITH =,store_id WITH =) WHERE (closed_at IS NULL)
);
COMMENT ON TABLE tezroq.plan_requests IS 'A request for contact. It grants no plan and proves no payment';

CREATE TABLE tezroq.store_plan_grants (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 plan_code text NOT NULL,
 plan_version integer NOT NULL,
 starts_at timestamptz NOT NULL DEFAULT now(),
 ends_at timestamptz,
 expiry_grace boolean NOT NULL DEFAULT true,
 -- A trial is free of charge, so a report must not count its price.
 trial boolean NOT NULL DEFAULT false,
 source text NOT NULL CHECK(source IN ('signup','backfill','operator')),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 500),
 actor_id uuid REFERENCES tezroq.users,
 request_id uuid,
 -- The reason of the last change. The audit log keeps each value.
 change_reason text CHECK(length(btrim(change_reason)) BETWEEN 1 AND 500),
 idempotency_key text CHECK(length(idempotency_key) BETWEEN 1 AND 128),
 idempotency_digest bytea CHECK(length(idempotency_digest)=32),
 version bigint NOT NULL DEFAULT 1 CHECK(version>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 FOREIGN KEY(plan_code,plan_version) REFERENCES tezroq.plan_versions,
 FOREIGN KEY(organization_id,store_id,request_id) REFERENCES tezroq.plan_requests,
 -- A grant that is cancelled before its start has an empty period.
 CHECK(ends_at>=starts_at),
 CHECK(plan_code='free' OR ends_at IS NOT NULL),
 CHECK(source='operator' OR plan_code='free'),
 CHECK(plan_code<>'free' OR NOT trial),
 UNIQUE(organization_id,store_id,idempotency_key),
 CHECK((idempotency_key IS NULL)=(idempotency_digest IS NULL)),
 CHECK(version=1 OR change_reason IS NOT NULL),
 CHECK(source<>'operator' OR actor_id IS NOT NULL),
 -- The free plan is the base below a paid grant, so the two can overlap.
 EXCLUDE USING gist (organization_id WITH =,store_id WITH =,(plan_code='free') WITH =,tstzrange(starts_at,ends_at) WITH &&)
);
COMMENT ON COLUMN tezroq.store_plan_grants.expiry_grace IS 'A paid plan works for 72 hours after its end. An end that the operator schedules has no grace';

CREATE TABLE tezroq.plan_overrides (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 metric text NOT NULL,
 kind text NOT NULL DEFAULT 'limit' CHECK(kind='limit'),
 amount bigint NOT NULL CHECK(amount>=0),
 starts_at timestamptz NOT NULL DEFAULT now(),
 ends_at timestamptz NOT NULL,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 500),
 actor_id uuid NOT NULL REFERENCES tezroq.users,
 -- The reason of the last change. The audit log keeps each value.
 change_reason text CHECK(length(btrim(change_reason)) BETWEEN 1 AND 500),
 idempotency_key text CHECK(length(idempotency_key) BETWEEN 1 AND 128),
 idempotency_digest bytea CHECK(length(idempotency_digest)=32),
 version bigint NOT NULL DEFAULT 1 CHECK(version>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 FOREIGN KEY(metric,kind) REFERENCES tezroq.plan_metrics(code,kind),
 CHECK(ends_at>=starts_at),
 UNIQUE(organization_id,store_id,idempotency_key),
 CHECK((idempotency_key IS NULL)=(idempotency_digest IS NULL)),
 CHECK(version=1 OR change_reason IS NOT NULL),
 EXCLUDE USING gist (organization_id WITH =,store_id WITH =,metric WITH =,tstzrange(starts_at,ends_at) WITH &&)
);

-- The domain tables give the usage, so this table repeats no total.
CREATE TABLE tezroq.plan_usage (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 metric text NOT NULL REFERENCES tezroq.plan_metrics,
 period date NOT NULL CHECK(extract(day FROM period)=1),
 grace_at timestamptz,
 shadow_refused bigint NOT NULL DEFAULT 0 CHECK(shadow_refused>=0),
 PRIMARY KEY(organization_id,store_id,metric,period),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.plan_usage.period IS 'First day of the month in Asia/Tashkent';
COMMENT ON COLUMN tezroq.plan_usage.grace_at IS 'Start of the only grace of this period';
COMMENT ON COLUMN tezroq.plan_usage.shadow_refused IS 'Actions that the enforce mode refuses. The shadow mode permitted them';
CREATE TABLE tezroq.plan_usage_events (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 metric text NOT NULL,
 period date NOT NULL,
 kind text NOT NULL CHECK(kind IN ('count','reversal')),
 source_id uuid NOT NULL,
 delta bigint NOT NULL CHECK(delta<>0),
 reason text CHECK(length(btrim(reason)) BETWEEN 1 AND 500),
 actor_id uuid REFERENCES tezroq.users,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id,metric,period) REFERENCES tezroq.plan_usage,
 -- One source counts once, also after a retry.
 UNIQUE(organization_id,store_id,metric,kind,source_id),
 CHECK(kind<>'reversal' OR (delta<0 AND reason IS NOT NULL AND actor_id IS NOT NULL))
);

-- A metric without a row is off. Only the migration role changes a mode.
CREATE TABLE tezroq.plan_rollout (
 metric text PRIMARY KEY REFERENCES tezroq.plan_metrics,
 mode text NOT NULL DEFAULT 'off' CHECK(mode IN ('off','shadow','enforce')),
 updated_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON tezroq.plans,tezroq.plan_metrics,tezroq.plan_versions,tezroq.plan_entitlements,tezroq.plan_requests,
 tezroq.store_plan_grants,tezroq.plan_overrides,tezroq.plan_usage,tezroq.plan_usage_events,tezroq.plan_rollout
 FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT ON tezroq.plans,tezroq.plan_metrics,tezroq.plan_entitlements,tezroq.plan_rollout,
 tezroq.plan_usage TO tezroq_api,tezroq_worker;
GRANT SELECT(plan_code,version,price_minor,currency,published_at) ON tezroq.plan_versions TO tezroq_api,tezroq_worker;
GRANT SELECT(organization_id,store_id,id,plan_code,plan_version,starts_at,ends_at,expiry_grace,trial,source,version,created_at)
 ON tezroq.store_plan_grants TO tezroq_api,tezroq_worker;
GRANT SELECT(organization_id,store_id,id,metric,kind,amount,starts_at,ends_at,version)
 ON tezroq.plan_overrides TO tezroq_api,tezroq_worker;
GRANT SELECT(organization_id,store_id,id,plan_code,plan_version,status,requester_id,contact_kind,contact,contact_verified,note,
  consent_version,consent_at,request_key,request_digest,version,created_at,closed_at),
 INSERT(organization_id,store_id,plan_code,plan_version,requester_id,contact_kind,contact,contact_verified,note,consent_version,request_key,request_digest)
 ON tezroq.plan_requests TO tezroq_api;

ALTER TABLE tezroq.plans ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.plan_metrics ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.plan_versions ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.plan_entitlements ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.plan_requests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.store_plan_grants ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.plan_overrides ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.plan_usage ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.plan_usage_events ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.plan_rollout ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;

CREATE POLICY definer ON tezroq.plans TO tezroq_migrate USING(true);
CREATE POLICY definer ON tezroq.plan_metrics TO tezroq_migrate USING(true);
CREATE POLICY definer ON tezroq.plan_versions TO tezroq_migrate USING(true);
CREATE POLICY definer ON tezroq.plan_entitlements TO tezroq_migrate USING(true);
CREATE POLICY definer ON tezroq.plan_requests TO tezroq_migrate USING(true);
CREATE POLICY definer ON tezroq.store_plan_grants TO tezroq_migrate USING(true);
CREATE POLICY definer ON tezroq.plan_overrides TO tezroq_migrate USING(true);
CREATE POLICY definer ON tezroq.plan_usage TO tezroq_migrate USING(true);
CREATE POLICY definer ON tezroq.plan_usage_events TO tezroq_migrate USING(true);
CREATE POLICY definer ON tezroq.plan_rollout TO tezroq_migrate USING(true);
CREATE POLICY catalog ON tezroq.plans FOR SELECT TO tezroq_api,tezroq_worker USING(true);
CREATE POLICY catalog ON tezroq.plan_metrics FOR SELECT TO tezroq_api,tezroq_worker USING(true);
CREATE POLICY catalog ON tezroq.plan_rollout FOR SELECT TO tezroq_api,tezroq_worker USING(true);
-- A draft version is visible only to the functions for the operator.
CREATE POLICY catalog ON tezroq.plan_versions FOR SELECT TO tezroq_api,tezroq_worker USING(published_at IS NOT NULL);
CREATE POLICY catalog ON tezroq.plan_entitlements FOR SELECT TO tezroq_api,tezroq_worker USING(
 EXISTS(SELECT FROM tezroq.plan_versions v WHERE v.plan_code=plan_entitlements.plan_code AND v.version=plan_entitlements.plan_version));
CREATE POLICY tenant ON tezroq.store_plan_grants FOR SELECT TO tezroq_api,tezroq_worker USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY tenant ON tezroq.plan_overrides FOR SELECT TO tezroq_api,tezroq_worker USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY tenant ON tezroq.plan_usage FOR SELECT TO tezroq_api,tezroq_worker USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
-- Support access is not a membership, so it cannot read or send a request.
CREATE POLICY owner ON tezroq.plan_requests TO tezroq_api USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid
 AND EXISTS(SELECT FROM tezroq.memberships m WHERE m.organization_id=plan_requests.organization_id
  AND m.store_id=plan_requests.store_id AND m.user_id=nullif(current_setting('app.actor_id',true),'')::uuid
  AND m.role='owner' AND m.blocked_at IS NULL)
) WITH CHECK(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid
 AND requester_id=nullif(current_setting('app.actor_id',true),'')::uuid
 AND EXISTS(SELECT FROM tezroq.memberships m WHERE m.organization_id=plan_requests.organization_id
  AND m.store_id=plan_requests.store_id AND m.user_id=requester_id
  AND m.role='owner' AND m.blocked_at IS NULL)
);

-- The audit log gets neither the contact nor the note.
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.plan_requests
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('plan_code','plan_version','status');
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.store_plan_grants
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('plan_code','plan_version','starts_at','ends_at','expiry_grace','trial','source','reason','change_reason');
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.plan_overrides
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('metric','amount','starts_at','ends_at','reason','change_reason');
CREATE TRIGGER audit AFTER INSERT ON tezroq.plan_usage_events
 FOR EACH ROW WHEN (NEW.kind<>'count') EXECUTE FUNCTION tezroq.record_change('metric','period','kind','delta','reason');

-- +goose StatementBegin
CREATE FUNCTION tezroq.guard_plan_version() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.published_at IS NOT NULL THEN
   RAISE EXCEPTION 'create a draft before publication' USING ERRCODE='23514',CONSTRAINT='plan_version_draft';
  END IF;
  RETURN NEW;
 END IF;
 IF OLD.published_at IS NOT NULL THEN
  RAISE EXCEPTION 'a published plan version is permanent' USING ERRCODE='23514',CONSTRAINT='plan_version_published';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF NEW.published_at IS NOT NULL AND EXISTS(SELECT FROM tezroq.plan_metrics m WHERE m.kind='limit' AND NOT EXISTS(
   SELECT FROM tezroq.plan_entitlements e WHERE e.plan_code=NEW.plan_code AND e.plan_version=NEW.version AND e.metric=m.code)) THEN
  RAISE EXCEPTION 'a plan version needs every limit' USING ERRCODE='23514',CONSTRAINT='plan_version_complete';
 END IF;
 RETURN NEW;
END $$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE FUNCTION tezroq.guard_plan_entitlement() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE published timestamptz;
BEGIN
 IF TG_OP='UPDATE' AND (OLD.plan_code,OLD.plan_version)<>(NEW.plan_code,NEW.plan_version) THEN
  RAISE EXCEPTION 'an entitlement stays in its version' USING ERRCODE='23514',CONSTRAINT='plan_version_published';
 END IF;
 -- The lock conflicts with a publication that runs at the same time.
 IF TG_OP='DELETE' THEN
  SELECT published_at INTO published FROM tezroq.plan_versions WHERE plan_code=OLD.plan_code AND version=OLD.plan_version FOR SHARE;
 ELSE
  SELECT published_at INTO published FROM tezroq.plan_versions WHERE plan_code=NEW.plan_code AND version=NEW.plan_version FOR SHARE;
 END IF;
 IF published IS NOT NULL THEN
  RAISE EXCEPTION 'a published plan version is permanent' USING ERRCODE='23514',CONSTRAINT='plan_version_published';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF NEW.amount>(SELECT ceiling FROM tezroq.plan_metrics WHERE code=NEW.metric) THEN
  RAISE EXCEPTION 'the amount exceeds the security limit' USING ERRCODE='23514',CONSTRAINT='plan_ceiling';
 END IF;
 RETURN NEW;
END $$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE FUNCTION tezroq.guard_plan_grant() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE changing text[] := ARRAY['ends_at','expiry_grace','change_reason','version'];
BEGIN
 IF TG_OP='DELETE' THEN
  RAISE EXCEPTION 'the plan history is permanent' USING ERRCODE='23514',CONSTRAINT='plan_history';
 END IF;
 IF TG_OP='UPDATE' THEN
  -- Only the end can change. A new plan is a new row.
  IF to_jsonb(OLD)-changing<>to_jsonb(NEW)-changing OR NEW.version<>OLD.version+1 THEN
   RAISE EXCEPTION 'the plan history is permanent' USING ERRCODE='23514',CONSTRAINT='plan_history';
  END IF;
  RETURN NEW;
 END IF;
 IF NOT EXISTS(SELECT FROM tezroq.plan_versions WHERE plan_code=NEW.plan_code AND version=NEW.plan_version AND published_at IS NOT NULL) THEN
  RAISE EXCEPTION 'the plan version is not published' USING ERRCODE='23514',CONSTRAINT='plan_version_unpublished';
 END IF;
 RETURN NEW;
END $$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE FUNCTION tezroq.guard_plan_override() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE changing text[] := ARRAY['ends_at','change_reason','version'];
BEGIN
 IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND
  (to_jsonb(OLD)-changing<>to_jsonb(NEW)-changing OR NEW.version<>OLD.version+1)) THEN
  RAISE EXCEPTION 'the plan history is permanent' USING ERRCODE='23514',CONSTRAINT='plan_history';
 END IF;
 IF NEW.amount>(SELECT ceiling FROM tezroq.plan_metrics WHERE code=NEW.metric) THEN
  RAISE EXCEPTION 'the amount exceeds the security limit' USING ERRCODE='23514',CONSTRAINT='plan_ceiling';
 END IF;
 RETURN NEW;
END $$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE FUNCTION tezroq.guard_plan_request() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE changing text[] := ARRAY['status','version','closed_at','reason','decided_by','contact','note'];
BEGIN
 IF TG_OP='DELETE' THEN
  RAISE EXCEPTION 'the plan history is permanent' USING ERRCODE='23514',CONSTRAINT='plan_history';
 END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'submitted' THEN
   RAISE EXCEPTION 'a request starts as submitted' USING ERRCODE='23514',CONSTRAINT='plan_request_status';
  END IF;
  IF NOT EXISTS(SELECT FROM tezroq.plan_versions WHERE plan_code=NEW.plan_code AND version=NEW.plan_version AND published_at IS NOT NULL) THEN
   RAISE EXCEPTION 'the plan version is not published' USING ERRCODE='23514',CONSTRAINT='plan_version_unpublished';
  END IF;
  RETURN NEW;
 END IF;
 IF to_jsonb(OLD)-changing<>to_jsonb(NEW)-changing THEN
  RAISE EXCEPTION 'the plan history is permanent' USING ERRCODE='23514',CONSTRAINT='plan_history';
 END IF;
 IF OLD.closed_at IS NOT NULL THEN
  -- Retention can only clear the personal data of a closed request.
  IF to_jsonb(OLD)-'contact'-'note'<>to_jsonb(NEW)-'contact'-'note' OR NEW.contact IS NOT NULL OR NEW.note IS NOT NULL THEN
   RAISE EXCEPTION 'a closed request is permanent' USING ERRCODE='23514',CONSTRAINT='plan_request_status';
  END IF;
  RETURN NEW;
 END IF;
 IF (NEW.contact,NEW.note) IS DISTINCT FROM (OLD.contact,OLD.note) OR NEW.version<>OLD.version+1
  OR NEW.status=OLD.status OR NEW.status='submitted' THEN
  RAISE EXCEPTION 'the request cannot have this status' USING ERRCODE='23514',CONSTRAINT='plan_request_status';
 END IF;
 RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON tezroq.plan_requests
 FOR EACH ROW EXECUTE FUNCTION tezroq.guard_plan_request();
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON tezroq.plan_versions
 FOR EACH ROW EXECUTE FUNCTION tezroq.guard_plan_version();
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON tezroq.plan_entitlements
 FOR EACH ROW EXECUTE FUNCTION tezroq.guard_plan_entitlement();
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON tezroq.store_plan_grants
 FOR EACH ROW EXECUTE FUNCTION tezroq.guard_plan_grant();
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON tezroq.plan_overrides
 FOR EACH ROW EXECUTE FUNCTION tezroq.guard_plan_override();

-- The pilot values of ADR-002. One so‘m has 100 minor units.
INSERT INTO tezroq.plans(code,rank,name_uz,name_ru) VALUES
 ('free',0,'Free','Free'),('start',1,'Boshlang‘ich','Начальный'),('pro',2,'Pro','Pro');
INSERT INTO tezroq.plan_metrics(code,kind,monthly,ceiling) VALUES
 ('products','limit',false,10000),('skus','limit',false,50000),('orders','limit',true,20000),
 ('staff','limit',false,50),('categories','limit',false,1000),('product_images','limit',false,20),
 ('storage_bytes','limit',false,107374182400),('import_rows','limit',true,20000),('import_job_rows','limit',false,100);
INSERT INTO tezroq.plan_versions(plan_code,version,price_minor) VALUES ('free',1,0),('start',1,7900000),('pro',1,14900000);
INSERT INTO tezroq.plan_entitlements(plan_code,plan_version,metric,kind,amount)
SELECT p.code,1,m.metric,'limit',CASE p.code WHEN 'free' THEN m.free WHEN 'start' THEN m.start ELSE m.pro END
FROM tezroq.plans p CROSS JOIN (VALUES
 ('products',50,500,2000),('skus',200,2000,10000),('orders',20,500,2000),('staff',0,2,5),
 ('categories',10,50,200),('product_images',4,8,12),('storage_bytes',209715200,2147483648,10737418240),
 ('import_rows',20,500,2000),('import_job_rows',20,100,100)) m(metric,free,start,pro);
UPDATE tezroq.plan_versions SET published_at=now();

-- A trigger covers every API version, also one that knows no plans. The client
-- cannot select the plan, and the grant commits together with the store.
-- +goose StatementBegin
CREATE FUNCTION tezroq.grant_free_plan() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO tezroq.store_plan_grants(organization_id,store_id,plan_code,plan_version,source,reason)
 SELECT NEW.organization_id,NEW.id,plan_code,version,'signup','New store' FROM tezroq.plan_versions
 WHERE plan_code='free' AND published_at IS NOT NULL ORDER BY version DESC LIMIT 1;
 RETURN NULL;
END $$;
-- +goose StatementEnd
CREATE TRIGGER free_plan AFTER INSERT ON tezroq.stores
 FOR EACH ROW EXECUTE FUNCTION tezroq.grant_free_plan();

-- Returns the stores without a grant. It adds the free plan only if apply is true.
-- +goose StatementBegin
CREATE FUNCTION tezroq.backfill_free_plans(apply boolean DEFAULT false) RETURNS TABLE(organization_id uuid,store_id uuid)
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
#variable_conflict use_column
BEGIN
 IF NOT apply THEN
  RETURN QUERY SELECT s.organization_id,s.id FROM tezroq.stores s
  WHERE NOT EXISTS(SELECT FROM tezroq.store_plan_grants g WHERE g.organization_id=s.organization_id AND g.store_id=s.id AND g.plan_code='free')
  ORDER BY 1,2;
  RETURN;
 END IF;
 RETURN QUERY INSERT INTO tezroq.store_plan_grants AS a (organization_id,store_id,plan_code,plan_version,source,reason)
 SELECT s.organization_id,s.id,'free',v.version,'backfill','Store older than the plans' FROM tezroq.stores s
 CROSS JOIN (SELECT version FROM tezroq.plan_versions WHERE plan_code='free' AND published_at IS NOT NULL ORDER BY version DESC LIMIT 1) v
 WHERE NOT EXISTS(SELECT FROM tezroq.store_plan_grants g WHERE g.organization_id=s.organization_id AND g.store_id=s.id AND g.plan_code='free')
 ORDER BY 1,2 ON CONFLICT DO NOTHING RETURNING a.organization_id,a.store_id;
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.guard_plan_version,tezroq.guard_plan_entitlement,tezroq.guard_plan_grant,
 tezroq.guard_plan_override,tezroq.guard_plan_request,tezroq.grant_free_plan,tezroq.backfill_free_plans FROM PUBLIC,tezroq_api,tezroq_worker;

-- +goose Down
-- A free grant of a new store follows from the store. Every other record is history.
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.stores,tezroq.store_plan_grants,tezroq.plan_requests,tezroq.plan_overrides,tezroq.plan_usage,tezroq.plan_versions IN ACCESS EXCLUSIVE MODE;
 IF EXISTS(SELECT FROM tezroq.store_plan_grants WHERE source='operator' OR ends_at IS NOT NULL)
 OR EXISTS(SELECT FROM tezroq.plan_requests) OR EXISTS(SELECT FROM tezroq.plan_overrides)
 OR EXISTS(SELECT FROM tezroq.plan_usage) OR EXISTS(SELECT FROM tezroq.plan_versions WHERE version>1) THEN
  RAISE EXCEPTION 'store plan history exists; roll forward';
 END IF;
END $$;
-- +goose StatementEnd
DROP TRIGGER free_plan ON tezroq.stores;
DROP TABLE tezroq.plan_rollout,tezroq.plan_usage_events,tezroq.plan_usage,tezroq.plan_overrides,
 tezroq.store_plan_grants,tezroq.plan_requests,tezroq.plan_entitlements,tezroq.plan_versions,tezroq.plan_metrics,tezroq.plans;
DROP FUNCTION tezroq.backfill_free_plans,tezroq.grant_free_plan,tezroq.guard_plan_request,tezroq.guard_plan_override,
 tezroq.guard_plan_grant,tezroq.guard_plan_entitlement,tezroq.guard_plan_version;
DROP EXTENSION btree_gist;
