-- +goose Up
-- Store-scoped event identity, authenticated user and HTTP correlation.
CREATE TABLE tezroq.audit_log (
    organization_id uuid NOT NULL,
    store_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    actor_id uuid NOT NULL REFERENCES tezroq.users,
    request_id text NOT NULL CHECK (request_id <> ''),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    action text NOT NULL CHECK (action IN ('INSERT','UPDATE','DELETE')),
    resource text NOT NULL,
    resource_id uuid NOT NULL,
    diff jsonb NOT NULL CHECK (jsonb_typeof(diff) = 'object'),
    PRIMARY KEY (organization_id, store_id, id),
    FOREIGN KEY (organization_id, store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.audit_log.resource_id IS 'Row UUID or membership user UUID; scope branch is in diff';
COMMENT ON COLUMN tezroq.audit_log.diff IS 'Allowlisted before and after values only';
CREATE INDEX audit_history ON tezroq.audit_log (organization_id, store_id, created_at DESC, id DESC);
REVOKE ALL ON tezroq.audit_log FROM PUBLIC, tezroq_api, tezroq_worker;
ALTER TABLE tezroq.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.audit_log USING (
    organization_id = nullif(current_setting('app.organization_id', true), '')::uuid
    AND store_id = nullif(current_setting('app.store_id', true), '')::uuid
);

-- +goose StatementBegin
CREATE FUNCTION tezroq.record_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    actor uuid := nullif(current_setting('app.actor_id', true), '')::uuid;
    prior jsonb := to_jsonb(OLD);
    current_row jsonb := to_jsonb(NEW);
    item jsonb := coalesce(current_row, prior);
    changes jsonb;
BEGIN
    -- Seed and maintenance SQL have no authenticated HTTP actor.
    IF actor IS NULL THEN RETURN NULL; END IF;
    SELECT jsonb_object_agg(k, jsonb_build_object('before', prior->k, 'after', current_row->k))
    INTO changes FROM unnest(TG_ARGV) AS fields(k)
    WHERE prior->k IS DISTINCT FROM current_row->k;
    IF changes IS NULL AND TG_OP = 'UPDATE' THEN RETURN NULL; END IF;
    INSERT INTO tezroq.audit_log
        (organization_id, store_id, actor_id, request_id, action, resource, resource_id, diff)
    VALUES ((item->>'organization_id')::uuid, coalesce(item->>'store_id',item->>'id')::uuid,
        actor, coalesce(nullif(current_setting('app.request_id', true), ''),gen_random_uuid()::text),
        TG_OP, TG_TABLE_NAME, coalesce(item->>'id',item->>'user_id')::uuid, coalesce(changes,'{}'));
    RETURN NULL;
END
$$;
-- +goose StatementEnd
REVOKE EXECUTE ON FUNCTION tezroq.record_change() FROM PUBLIC, tezroq_api, tezroq_worker;
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.stores
    FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('slug','locale','time_zone','currency');
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON tezroq.memberships
    FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('role','blocked_at');
CREATE TRIGGER audit AFTER INSERT OR DELETE ON tezroq.member_scopes
    FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('branch_id');
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.invitations
    FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('role','branch_ids','accepted_at','revoked_at');

-- +goose Down
DROP TRIGGER audit ON tezroq.invitations;
DROP TRIGGER audit ON tezroq.member_scopes;
DROP TRIGGER audit ON tezroq.memberships;
DROP TRIGGER audit ON tezroq.stores;
DROP FUNCTION tezroq.record_change();
DROP TABLE tezroq.audit_log;
