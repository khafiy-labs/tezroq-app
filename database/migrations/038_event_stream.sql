-- +goose NO TRANSACTION
-- +goose Up
-- The dashboard stream reads the active store's events.
GRANT SELECT (id,organization_id,store_id,kind,order_id,created_at) ON tezroq.outbox TO tezroq_api;
CREATE POLICY reader ON tezroq.outbox FOR SELECT TO tezroq_api USING (
    organization_id = nullif(current_setting('app.organization_id',true),'')::uuid
    AND store_id = nullif(current_setting('app.store_id',true),'')::uuid
);
CREATE INDEX CONCURRENTLY store_events ON tezroq.outbox (organization_id,store_id,created_at);
-- +goose Down
DROP INDEX CONCURRENTLY tezroq.store_events;
DROP POLICY reader ON tezroq.outbox;
REVOKE SELECT (id,organization_id,store_id,kind,order_id,created_at) ON tezroq.outbox FROM tezroq_api;
