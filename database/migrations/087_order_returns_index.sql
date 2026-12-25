-- +goose NO TRANSACTION
-- +goose Up
CREATE INDEX CONCURRENTLY IF NOT EXISTS order_returns_order_line_idx ON tezroq.order_returns(organization_id,store_id,order_id,line_no);
-- +goose Down
DROP INDEX CONCURRENTLY IF EXISTS tezroq.order_returns_order_line_idx;
