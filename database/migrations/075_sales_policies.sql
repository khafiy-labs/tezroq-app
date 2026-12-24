-- +goose Up
-- How a store sells: the path of an order, the ways to receive it and the
-- payment rules. A store without an active row keeps the default: a direct
-- order with every payment method that is ready.
CREATE TABLE tezroq.sales_policies (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 version bigint NOT NULL CHECK (version>0),
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 terms jsonb NOT NULL CHECK (jsonb_typeof(terms)='object'),
 actor_id uuid NOT NULL REFERENCES tezroq.users,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 activated_at timestamptz,
 PRIMARY KEY (organization_id,store_id,version),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON TABLE tezroq.sales_policies IS 'Append-only versions. The active policy is the highest activated version';
COMMENT ON COLUMN tezroq.sales_policies.id IS 'Identity of the row in the audit log';
COMMENT ON COLUMN tezroq.sales_policies.terms IS 'A draft can be incomplete. The API activates only complete terms';
REVOKE ALL ON tezroq.sales_policies FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT(organization_id,store_id,version,terms,actor_id),UPDATE(activated_at) ON tezroq.sales_policies TO tezroq_api;
ALTER TABLE tezroq.sales_policies ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.sales_policies USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
-- A version is activated once and stays activated.
CREATE POLICY activate_once ON tezroq.sales_policies AS RESTRICTIVE FOR UPDATE
 USING (activated_at IS NULL) WITH CHECK (activated_at IS NOT NULL);
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.sales_policies
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('version','terms','activated_at');

-- +goose Down
DROP TABLE tezroq.sales_policies;
