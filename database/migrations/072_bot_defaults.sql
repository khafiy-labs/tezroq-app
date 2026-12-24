-- +goose Up
-- An empty list is the safe answer for a bot that is already connected. Its
-- texts can come from its owner, so nothing treats them as store defaults.
ALTER TABLE tezroq.store_bots ADD COLUMN default_fields text[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN tezroq.store_bots.default_fields IS 'Fields that hold a value from the store data. All other fields are custom';

-- +goose Down
ALTER TABLE tezroq.store_bots DROP COLUMN default_fields;
