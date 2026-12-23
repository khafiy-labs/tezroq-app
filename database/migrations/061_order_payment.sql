-- +goose NO TRANSACTION
-- +goose Up
-- Both columns are NULL for older orders and for manual sales without a method.
-- The API has no UPDATE privilege on them, so an order keeps its first terms.
ALTER TABLE tezroq.orders ADD payment_method text, ADD payment_snapshot jsonb;
COMMENT ON COLUMN tezroq.orders.payment_method IS 'Method that the buyer selected. NULL when it is unknown';
COMMENT ON COLUMN tezroq.orders.payment_snapshot IS 'Payment settings at checkout, with the full account of the seller. Never log it';
ALTER TABLE tezroq.orders ADD CONSTRAINT order_payment_method CHECK (payment_method IN ('cash','transfer','click')) NOT VALID;
ALTER TABLE tezroq.orders VALIDATE CONSTRAINT order_payment_method;
ALTER TABLE tezroq.orders ADD CONSTRAINT order_payment_snapshot CHECK ((payment_method IS NULL)=(payment_snapshot IS NULL)) NOT VALID;
ALTER TABLE tezroq.orders VALIDATE CONSTRAINT order_payment_snapshot;
CREATE UNIQUE INDEX CONCURRENTLY live_payment_attempt ON tezroq.payment_attempts(organization_id,store_id,order_id)
 WHERE status IN ('open','pending_review');
CREATE INDEX CONCURRENTLY order_payment_attempts ON tezroq.payment_attempts(organization_id,store_id,order_id,created_at DESC);

-- +goose Down
DROP INDEX CONCURRENTLY tezroq.order_payment_attempts;
DROP INDEX CONCURRENTLY tezroq.live_payment_attempt;
ALTER TABLE tezroq.orders DROP payment_snapshot, DROP payment_method;
