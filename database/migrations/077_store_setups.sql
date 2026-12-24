-- +goose Up
-- The answers of the owner who opens a store. The store itself is the draft, so
-- each device continues from the same row. A store without a row is older than
-- this table and has nothing to finish.
CREATE TABLE tezroq.store_setups (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 version bigint NOT NULL DEFAULT 1 CHECK (version>0),
 answers jsonb NOT NULL CHECK (jsonb_typeof(answers)='object'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 completed_at timestamptz,
 PRIMARY KEY (organization_id,store_id),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON TABLE tezroq.store_setups IS 'The first questions about a new store. A completed row never changes';
COMMENT ON COLUMN tezroq.store_setups.id IS 'Identity of the row in the audit log';
COMMENT ON COLUMN tezroq.store_setups.answers IS 'Only what the owner selected. A missing answer is a recommendation, not a choice';
REVOKE ALL ON tezroq.store_setups FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT(organization_id,store_id,answers),UPDATE(version,answers,completed_at) ON tezroq.store_setups TO tezroq_api;
ALTER TABLE tezroq.store_setups ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.store_setups USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
-- The list of stores has no store scope, only a user.
CREATE POLICY member ON tezroq.store_setups FOR SELECT USING (EXISTS (
 SELECT FROM tezroq.memberships m WHERE m.organization_id=store_setups.organization_id AND m.store_id=store_setups.store_id
  AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid));
CREATE POLICY open_only ON tezroq.store_setups AS RESTRICTIVE FOR UPDATE USING (completed_at IS NULL) WITH CHECK (true);
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.store_setups
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('version','answers','completed_at');

-- +goose Down
DROP TABLE tezroq.store_setups;
