-- +goose Up
-- Immutable per-store revisions. Version zero is the implicit system default.
CREATE TABLE tezroq.settings_versions (
    organization_id uuid NOT NULL,
    store_id uuid NOT NULL,
    version bigint NOT NULL CHECK (version > 0),
    schema_version integer NOT NULL CHECK (schema_version = 1),
    layers jsonb NOT NULL CHECK (jsonb_typeof(layers) = 'object'),
    actor_id uuid NOT NULL REFERENCES tezroq.users,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (organization_id, store_id, version),
    FOREIGN KEY (organization_id, store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.settings_versions.layers IS 'Sparse overrides interpreted by schema_version, including template snapshot';
REVOKE ALL ON tezroq.settings_versions FROM PUBLIC, tezroq_api, tezroq_worker;
GRANT SELECT, INSERT ON tezroq.settings_versions TO tezroq_api;
ALTER TABLE tezroq.settings_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.settings_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.settings_versions USING (
    organization_id = nullif(current_setting('app.organization_id', true), '')::uuid
    AND store_id = nullif(current_setting('app.store_id', true), '')::uuid
);

-- +goose Down
DROP TABLE tezroq.settings_versions;
