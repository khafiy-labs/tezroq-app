-- +goose Up
CREATE SCHEMA IF NOT EXISTS jobs;
GRANT USAGE ON SCHEMA jobs TO tezroq_worker;
ALTER DEFAULT PRIVILEGES IN SCHEMA jobs GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tezroq_worker;
ALTER DEFAULT PRIVILEGES IN SCHEMA jobs GRANT USAGE ON SEQUENCES TO tezroq_worker;

CREATE TABLE tezroq.outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL,
    store_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind <> ''),
    created_at timestamptz NOT NULL DEFAULT now(),
    dispatched_at timestamptz,
    UNIQUE (organization_id, store_id, id),
    FOREIGN KEY (organization_id, store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.outbox.kind IS 'Versioned domain event name';
COMMENT ON COLUMN tezroq.outbox.dispatched_at IS 'NULL until River enqueue commits';
CREATE INDEX pending_events ON tezroq.outbox (created_at,id) WHERE dispatched_at IS NULL;
CREATE TABLE tezroq.inbox (
    organization_id uuid NOT NULL,
    store_id uuid NOT NULL,
    event_id uuid NOT NULL,
    consumer text NOT NULL CHECK (consumer <> ''),
    received_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (consumer,event_id),
    FOREIGN KEY (organization_id,store_id,event_id) REFERENCES tezroq.outbox(organization_id,store_id,id)
);
COMMENT ON COLUMN tezroq.inbox.consumer IS 'Stable receipt owner for duplicate suppression';
REVOKE ALL ON tezroq.outbox, tezroq.inbox FROM tezroq_api, tezroq_worker;
GRANT INSERT (organization_id,store_id,kind) ON tezroq.outbox TO tezroq_api;
GRANT SELECT, UPDATE(dispatched_at) ON tezroq.outbox TO tezroq_worker;
GRANT INSERT, SELECT ON tezroq.inbox TO tezroq_worker;
ALTER TABLE tezroq.outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY producer ON tezroq.outbox FOR INSERT TO tezroq_api WITH CHECK (
    organization_id = nullif(current_setting('app.organization_id',true),'')::uuid
    AND store_id = nullif(current_setting('app.store_id',true),'')::uuid
);
CREATE POLICY dispatcher ON tezroq.outbox TO tezroq_worker USING (true);
ALTER TABLE tezroq.inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.inbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.inbox TO tezroq_worker USING (
    organization_id = nullif(current_setting('app.organization_id',true),'')::uuid
    AND store_id = nullif(current_setting('app.store_id',true),'')::uuid
);

-- +goose Down
DROP TABLE tezroq.inbox, tezroq.outbox;
-- Retain River job history for recovery.
