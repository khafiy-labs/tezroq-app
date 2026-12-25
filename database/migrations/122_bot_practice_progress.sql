-- +goose Up
ALTER TABLE tezroq.bot_test_orders ADD COLUMN status text NOT NULL DEFAULT 'pending';
ALTER TABLE tezroq.bot_test_orders ADD CONSTRAINT bot_test_orders_status_check
 CHECK (status IN ('pending','confirmed','processing','ready','completed')) NOT VALID;
ALTER TABLE tezroq.bot_test_orders VALIDATE CONSTRAINT bot_test_orders_status_check;
GRANT UPDATE(status) ON tezroq.bot_test_orders TO tezroq_api;

-- +goose Down
REVOKE UPDATE(status) ON tezroq.bot_test_orders FROM tezroq_api;
ALTER TABLE tezroq.bot_test_orders DROP CONSTRAINT bot_test_orders_status_check;
ALTER TABLE tezroq.bot_test_orders DROP COLUMN status;
