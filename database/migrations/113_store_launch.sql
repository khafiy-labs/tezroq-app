-- +goose Up
-- The first opening of a store. A launched store never returns to the opening
-- flow, also when it is closed again.
ALTER TABLE tezroq.store_setups ADD COLUMN launched_at timestamptz;
COMMENT ON TABLE tezroq.store_setups IS 'The first questions about a new store. A completed row of a launched store never changes';
COMMENT ON COLUMN tezroq.store_setups.completed_at IS 'When the answers became the first sales policy. The owner can change them until the launch';
COMMENT ON COLUMN tezroq.store_setups.launched_at IS 'When the sales state first left draft. Only the trigger of sales_states sets it. A store without a row is older than the setup and counts as launched';

ALTER TABLE tezroq.store_setups NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.sales_states NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.settings_versions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.orders NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.order_history NO FORCE ROW LEVEL SECURITY;
UPDATE tezroq.store_setups u SET launched_at=f.at FROM (
 SELECT organization_id,store_id,min(at) AS at FROM (
  SELECT x.organization_id,x.store_id,x.created_at AS at FROM tezroq.sales_states x WHERE x.state<>'draft'
  UNION ALL
  SELECT v.organization_id,v.store_id,v.created_at FROM tezroq.settings_versions v
   WHERE jsonb_typeof(v.layers->'storefront') IS DISTINCT FROM 'object' OR (v.layers->'storefront'->>'open')::bool
  UNION ALL
  SELECT o.organization_id,o.store_id,coalesce((SELECT min(h.created_at) FROM tezroq.order_history h
   WHERE h.organization_id=o.organization_id AND h.store_id=o.store_id AND h.order_id=o.id),now()) FROM tezroq.orders o
 ) e GROUP BY organization_id,store_id
) f WHERE f.organization_id=u.organization_id AND f.store_id=u.store_id;
ALTER TABLE tezroq.store_setups FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.sales_states FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.settings_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.orders FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.order_history FORCE ROW LEVEL SECURITY;

DROP TRIGGER audit ON tezroq.store_setups;
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.store_setups
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('version','answers','completed_at','launched_at');

-- The owner can correct the answers until the launch.
DROP POLICY open_only ON tezroq.store_setups;
CREATE POLICY open_only ON tezroq.store_setups AS RESTRICTIVE FOR UPDATE TO tezroq_api
 USING (completed_at IS NULL OR launched_at IS NULL) WITH CHECK (true);
CREATE POLICY definer ON tezroq.store_setups TO tezroq_migrate USING(true);

-- The runtime has no grant on launched_at. Each version of the API, also an
-- older one during a deployment, records the launch in its own transaction.
-- +goose StatementBegin
CREATE FUNCTION tezroq.record_launch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE tezroq.store_setups SET launched_at=NEW.created_at
  WHERE organization_id=NEW.organization_id AND store_id=NEW.store_id AND launched_at IS NULL;
 RETURN NULL;
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.record_launch() FROM PUBLIC,tezroq_api,tezroq_worker;
CREATE TRIGGER launch AFTER INSERT ON tezroq.sales_states
 FOR EACH ROW WHEN (NEW.state<>'draft') EXECUTE FUNCTION tezroq.record_launch();

-- +goose Down
-- A second Up finds the launches again from the same facts.
DROP TRIGGER launch ON tezroq.sales_states;
DROP FUNCTION tezroq.record_launch();
DROP POLICY definer ON tezroq.store_setups;
DROP POLICY open_only ON tezroq.store_setups;
CREATE POLICY open_only ON tezroq.store_setups AS RESTRICTIVE FOR UPDATE USING (completed_at IS NULL) WITH CHECK (true);
DROP TRIGGER audit ON tezroq.store_setups;
ALTER TABLE tezroq.store_setups DROP COLUMN launched_at;
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.store_setups
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('version','answers','completed_at');
COMMENT ON TABLE tezroq.store_setups IS 'The first questions about a new store. A completed row never changes';
COMMENT ON COLUMN tezroq.store_setups.completed_at IS NULL;
