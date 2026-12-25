-- +goose Up
ALTER TABLE tezroq.bot_test_orders ADD COLUMN status text NOT NULL DEFAULT 'pending'
 CHECK (status IN ('pending','confirmed','processing','ready','completed'));
GRANT UPDATE(status) ON tezroq.bot_test_orders TO tezroq_api;

-- +goose Down
REVOKE UPDATE(status) ON tezroq.bot_test_orders FROM tezroq_api;
ALTER TABLE tezroq.bot_test_orders DROP COLUMN status;
