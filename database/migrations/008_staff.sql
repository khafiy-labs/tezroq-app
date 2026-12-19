-- +goose Up
-- A blocked member keeps its membership row for history but loses access.
ALTER TABLE tezroq.memberships ADD COLUMN blocked_at timestamptz;

-- Every store keeps at least one active owner. The advisory lock serializes
-- owner changes of one store, and each statement inside the function takes a
-- fresh snapshot, so a second concurrent demotion sees the first one after it
-- commits and fails here.
-- +goose StatementBegin
CREATE FUNCTION tezroq.keep_store_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF OLD.role <> 'owner' OR OLD.blocked_at IS NOT NULL THEN
        RETURN NULL;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('tezroq.owner:' || OLD.store_id::text, 0));
    IF NOT EXISTS (
        SELECT FROM tezroq.memberships
        WHERE organization_id = OLD.organization_id AND store_id = OLD.store_id
          AND role = 'owner' AND blocked_at IS NULL
    ) THEN
        RAISE EXCEPTION 'store needs an active owner'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'last_owner';
    END IF;
    RETURN NULL;
END
$$;
-- +goose StatementEnd
CREATE TRIGGER keep_store_owner AFTER UPDATE OF role, blocked_at OR DELETE ON tezroq.memberships
    FOR EACH ROW EXECUTE FUNCTION tezroq.keep_store_owner();
REVOKE EXECUTE ON FUNCTION tezroq.keep_store_owner() FROM tezroq_api, tezroq_worker, PUBLIC;

GRANT UPDATE (role, blocked_at), DELETE ON tezroq.memberships TO tezroq_api;
GRANT INSERT, DELETE ON tezroq.member_scopes TO tezroq_api;

-- One-time staff invitations. Only the SHA-256 digest of the token is kept.
CREATE TABLE tezroq.invitations (
    organization_id uuid NOT NULL,
    store_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    email text NOT NULL CHECK (email <> '' AND length(email) <= 254),
    role text NOT NULL REFERENCES tezroq.roles,
    branch_ids uuid[] NOT NULL DEFAULT '{}',
    token_digest bytea NOT NULL UNIQUE CHECK (length(token_digest) = 32),
    invited_by uuid NOT NULL REFERENCES tezroq.users,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
    accepted_at timestamptz,
    revoked_at timestamptz,
    PRIMARY KEY (organization_id, store_id, id),
    FOREIGN KEY (organization_id, store_id) REFERENCES tezroq.stores,
    CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
-- At most one open invitation per email and store.
CREATE UNIQUE INDEX invitations_open ON tezroq.invitations (organization_id, store_id, lower(email))
    WHERE accepted_at IS NULL AND revoked_at IS NULL;
REVOKE ALL ON tezroq.invitations FROM tezroq_worker, tezroq_api;
GRANT SELECT, INSERT, UPDATE (accepted_at, revoked_at) ON tezroq.invitations TO tezroq_api;
ALTER TABLE tezroq.invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.invitations USING (
    organization_id = nullif(current_setting('app.organization_id', true), '')::uuid
    AND store_id = nullif(current_setting('app.store_id', true), '')::uuid
);
-- The invitee finds its invitation by token before it has a tenant context.
CREATE POLICY invitee ON tezroq.invitations FOR SELECT USING (
    token_digest = decode(nullif(current_setting('app.invitation', true), ''), 'hex')
);

-- +goose Down
DROP TABLE tezroq.invitations;
REVOKE INSERT, DELETE ON tezroq.member_scopes FROM tezroq_api;
REVOKE UPDATE (role, blocked_at), DELETE ON tezroq.memberships FROM tezroq_api;
DROP TRIGGER keep_store_owner ON tezroq.memberships;
DROP FUNCTION tezroq.keep_store_owner();
ALTER TABLE tezroq.memberships DROP COLUMN blocked_at;
