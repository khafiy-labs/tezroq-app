-- +goose Up
-- Whether a store takes new business. Only the owner changes it, and orders
-- that exist continue in every state.
INSERT INTO tezroq.permissions(code,description) VALUES ('store.sales_manage','Savdoni ochish, vaqtincha yopish va qayta ochish');
INSERT INTO tezroq.role_permissions(role,permission,scope) VALUES ('owner','store.sales_manage','store');

CREATE TABLE tezroq.sales_states (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 version bigint NOT NULL CHECK (version>0),
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 state text NOT NULL CHECK (state IN ('draft','inquiries_only','live','paused')),
 actor_id uuid NOT NULL REFERENCES tezroq.users,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (organization_id,store_id,version),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON TABLE tezroq.sales_states IS 'Append-only versions. A store without a row takes its state from storefront.open of its settings';
COMMENT ON COLUMN tezroq.sales_states.id IS 'Identity of the row in the audit log';
REVOKE ALL ON tezroq.sales_states FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT(organization_id,store_id,version,state,actor_id) ON tezroq.sales_states TO tezroq_api;
ALTER TABLE tezroq.sales_states ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.sales_states USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE TRIGGER audit AFTER INSERT ON tezroq.sales_states
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('version','state');

-- Which optional sections the menu hides. It changes no access and no work.
CREATE TABLE tezroq.store_panels (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 hidden text[] NOT NULL DEFAULT '{}' CHECK (hidden <@ ARRAY['inventory','reservations','messages','delivery']),
 PRIMARY KEY (organization_id,store_id),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.store_panels.id IS 'Identity of the row in the audit log';
REVOKE ALL ON tezroq.store_panels FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT(organization_id,store_id,hidden),UPDATE(hidden) ON tezroq.store_panels TO tezroq_api;
ALTER TABLE tezroq.store_panels ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.store_panels USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
-- The list of stores has no store scope, only a user.
CREATE POLICY member ON tezroq.store_panels FOR SELECT USING (EXISTS (
 SELECT FROM tezroq.memberships m WHERE m.organization_id=store_panels.organization_id AND m.store_id=store_panels.store_id
  AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid));
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.store_panels
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('hidden');

-- An API older than sales_policies knows only storefront.open and sells
-- directly in an open store. So a store that sells by a quote always has
-- open=false there, and its real state is in sales_states.
ALTER TABLE tezroq.stores NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.sales_policies NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.settings_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.sales_states NO FORCE ROW LEVEL SECURITY;
CREATE TEMP TABLE open_quotes ON COMMIT DROP AS
 SELECT p.organization_id,p.store_id,p.actor_id,coalesce(v.version,0) AS version,coalesce(v.layers,'{}') AS layers
 FROM (SELECT DISTINCT ON (organization_id,store_id) * FROM tezroq.sales_policies
  WHERE activated_at IS NOT NULL ORDER BY organization_id,store_id,version DESC) p
 LEFT JOIN LATERAL (SELECT s.version,s.layers FROM tezroq.settings_versions s
  WHERE s.organization_id=p.organization_id AND s.store_id=p.store_id ORDER BY s.version DESC LIMIT 1) v ON true
 WHERE p.terms->>'path'='quote'
 AND (jsonb_typeof(v.layers->'storefront') IS DISTINCT FROM 'object' OR (v.layers->'storefront'->>'open')::bool);
INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id)
 SELECT organization_id,store_id,1,'live',actor_id FROM open_quotes;
INSERT INTO tezroq.settings_versions(organization_id,store_id,version,schema_version,layers,actor_id)
 SELECT organization_id,store_id,version+1,1,layers||jsonb_build_object('storefront',
  CASE WHEN jsonb_typeof(layers->'storefront')='object' THEN layers->'storefront'
  ELSE '{"color":"#b83a14","logo":"","require_name":true,"require_phone":true,"product_link":""}' END||'{"open":false}'),actor_id FROM open_quotes;
ALTER TABLE tezroq.stores FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.sales_policies FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.settings_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.sales_states FORCE ROW LEVEL SECURITY;

-- The database keeps this rule, so an older API cannot open such a store
-- either. It runs at the commit, because one transaction changes both tables.
-- +goose StatementBegin
CREATE FUNCTION tezroq.keep_quote_closed() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (SELECT p.terms->>'path' FROM tezroq.sales_policies p
  WHERE p.organization_id=NEW.organization_id AND p.store_id=NEW.store_id AND p.activated_at IS NOT NULL ORDER BY p.version DESC LIMIT 1)='quote'
 AND coalesce((SELECT CASE WHEN jsonb_typeof(v.layers->'storefront')='object' THEN coalesce((v.layers->'storefront'->>'open')::bool,false) ELSE true END
  FROM tezroq.settings_versions v WHERE v.organization_id=NEW.organization_id AND v.store_id=NEW.store_id ORDER BY v.version DESC LIMIT 1),true)
 THEN RAISE EXCEPTION 'a store that sells by a quote cannot be open for direct orders' USING ERRCODE='check_violation', CONSTRAINT='quote_store_closed'; END IF;
 RETURN NULL;
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.keep_quote_closed() FROM PUBLIC,tezroq_api,tezroq_worker;
CREATE CONSTRAINT TRIGGER quote_closed AFTER INSERT ON tezroq.settings_versions
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tezroq.keep_quote_closed();
CREATE CONSTRAINT TRIGGER quote_closed AFTER INSERT OR UPDATE ON tezroq.sales_policies
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tezroq.keep_quote_closed();

-- +goose Down
-- The stores that sell by a quote stay closed in their settings.
DROP TRIGGER quote_closed ON tezroq.sales_policies;
DROP TRIGGER quote_closed ON tezroq.settings_versions;
DROP FUNCTION tezroq.keep_quote_closed();
DROP TABLE tezroq.store_panels;
DROP TABLE tezroq.sales_states;
DELETE FROM tezroq.role_permissions WHERE permission='store.sales_manage';
DELETE FROM tezroq.permissions WHERE code='store.sales_manage';
