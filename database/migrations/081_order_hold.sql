-- +goose Up
-- NULL for older orders. The API has no UPDATE privilege on it, so an order
-- keeps the deadline of its confirmation when a later hold replaces the first.
ALTER TABLE tezroq.orders ADD hold_expires_at timestamptz;
COMMENT ON COLUMN tezroq.orders.hold_expires_at IS 'Deadline of the reservation at checkout';

-- +goose Down
ALTER TABLE tezroq.orders DROP hold_expires_at;
