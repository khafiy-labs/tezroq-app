-- +goose Up
ALTER TABLE tezroq.products ADD COLUMN cost_minor bigint CHECK (cost_minor >= 0);
-- +goose Down
ALTER TABLE tezroq.products DROP COLUMN cost_minor;
