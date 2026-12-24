-- +goose NO TRANSACTION
-- +goose Up
CREATE INDEX CONCURRENTLY IF NOT EXISTS transfer_retry_attempt_idx ON tezroq.transfer_retry_grants(organization_id,store_id,attempt_id,granted_at DESC,id DESC);
-- +goose Down
DROP INDEX CONCURRENTLY IF EXISTS tezroq.transfer_retry_attempt_idx;
