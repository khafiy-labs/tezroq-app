-- +goose Up
-- One account opens one store. The row stays when the owner later leaves the
-- store, so a new session or a changed role does not allow a second store.
-- Owners from before this migration have no row. The API checks their memberships.
CREATE TABLE tezroq.store_creations (
    user_id uuid PRIMARY KEY REFERENCES tezroq.users,
    organization_id uuid NOT NULL,
    store_id uuid NOT NULL,
    request_digest bytea CHECK (length(request_digest) = 32),
    created_at timestamptz NOT NULL DEFAULT now(),
    -- The API takes the row before it creates the store, so parallel requests wait here.
    FOREIGN KEY (organization_id, store_id) REFERENCES tezroq.stores DEFERRABLE INITIALLY DEFERRED
);
COMMENT ON TABLE tezroq.store_creations IS 'The only store that each account has opened';
COMMENT ON COLUMN tezroq.store_creations.request_digest IS 'SHA-256 of the Idempotency-Key and the name. NULL without a key';
REVOKE ALL ON tezroq.store_creations FROM tezroq_worker, tezroq_api;
GRANT SELECT, INSERT ON tezroq.store_creations TO tezroq_api;
ALTER TABLE tezroq.store_creations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.store_creations FORCE ROW LEVEL SECURITY;
CREATE POLICY creator ON tezroq.store_creations USING (
    user_id = nullif(current_setting('app.user_id', true), '')::uuid
);

-- +goose Down
DROP TABLE tezroq.store_creations;
