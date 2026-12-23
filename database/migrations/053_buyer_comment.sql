-- +goose Up
ALTER TABLE tezroq.orders ADD buyer_comment text;
COMMENT ON COLUMN tezroq.orders.buyer_comment IS 'Optional wish that the buyer typed at checkout';

-- +goose Down
ALTER TABLE tezroq.orders DROP buyer_comment;
