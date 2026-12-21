-- +goose NO TRANSACTION
-- +goose Up
CREATE INDEX CONCURRENTLY receipt_expiry ON tezroq.inbox(completed_at,event_id) WHERE consumer='receipt';

-- +goose Down
DROP INDEX CONCURRENTLY tezroq.receipt_expiry;
