-- +goose NO TRANSACTION
-- +goose Up
-- The first record of an order gives its month for the order limit.
CREATE INDEX CONCURRENTLY order_starts ON tezroq.order_history(organization_id,store_id,created_at) WHERE version=1;

-- +goose Down
DROP INDEX CONCURRENTLY tezroq.order_starts;
