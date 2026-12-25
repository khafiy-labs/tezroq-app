-- +goose NO TRANSACTION
-- +goose Up
CREATE INDEX CONCURRENTLY IF NOT EXISTS buyer_notice_pending ON tezroq.buyer_notice_events(next_attempt_at,created_at,id) WHERE handled_at IS NULL;
-- +goose Down
DROP INDEX CONCURRENTLY IF EXISTS tezroq.buyer_notice_pending;
