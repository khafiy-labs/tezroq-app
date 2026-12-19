-- +goose Up
CREATE VIEW tezroq.readiness AS SELECT NOT pg_is_in_recovery() AS primary_node;
COMMENT ON COLUMN tezroq.readiness.primary_node IS 'True on a server outside recovery';

-- +goose Down
DROP VIEW tezroq.readiness;
