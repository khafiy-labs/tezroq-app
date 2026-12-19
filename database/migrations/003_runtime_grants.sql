-- +goose Up
-- Runtime roles read and write data owned by tezroq_migrate. Later migrations
-- narrow this per table, e.g. REVOKE UPDATE, DELETE on append-only audit tables.
GRANT USAGE ON SCHEMA tezroq TO tezroq_api, tezroq_worker;
GRANT SELECT ON ALL TABLES IN SCHEMA tezroq TO tezroq_api, tezroq_worker;
ALTER DEFAULT PRIVILEGES IN SCHEMA tezroq
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tezroq_api, tezroq_worker;
ALTER DEFAULT PRIVILEGES IN SCHEMA tezroq
  GRANT USAGE, SELECT ON SEQUENCES TO tezroq_api, tezroq_worker;
ALTER DEFAULT PRIVILEGES IN SCHEMA tezroq
  GRANT EXECUTE ON FUNCTIONS TO tezroq_api, tezroq_worker;

-- +goose Down
ALTER DEFAULT PRIVILEGES IN SCHEMA tezroq
  REVOKE EXECUTE ON FUNCTIONS FROM tezroq_api, tezroq_worker;
ALTER DEFAULT PRIVILEGES IN SCHEMA tezroq
  REVOKE USAGE, SELECT ON SEQUENCES FROM tezroq_api, tezroq_worker;
ALTER DEFAULT PRIVILEGES IN SCHEMA tezroq
  REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM tezroq_api, tezroq_worker;
REVOKE SELECT ON ALL TABLES IN SCHEMA tezroq FROM tezroq_api, tezroq_worker;
REVOKE USAGE ON SCHEMA tezroq FROM tezroq_api, tezroq_worker;
