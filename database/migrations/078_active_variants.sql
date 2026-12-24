-- +goose Up
ALTER TABLE tezroq.variants ADD COLUMN active boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN tezroq.variants.active IS 'False keeps the stock and the orders of the variant and hides it from buyers';
GRANT UPDATE(active) ON tezroq.variants TO tezroq_api;

-- +goose Down
ALTER TABLE tezroq.variants DROP COLUMN active;
