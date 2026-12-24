-- +goose Up
-- NULL for a delivery, for older orders and for a store without a saved point.
-- The API has no UPDATE privilege on it, so an order keeps the point that the
-- buyer confirmed.
ALTER TABLE tezroq.orders ADD pickup_point jsonb;
COMMENT ON COLUMN tezroq.orders.pickup_point IS 'Address and hours of the pickup at checkout';

-- +goose Down
ALTER TABLE tezroq.orders DROP pickup_point;
