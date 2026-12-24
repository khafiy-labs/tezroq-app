-- sqlc reads this file instead of migration 048, because goose_db_version is
-- not in a migration.
CREATE TABLE tezroq.schema_version (version bigint);
CREATE TABLE jobs.monitor (singleton boolean PRIMARY KEY, dispatched timestamptz, stock bigint, journal bigint);
CREATE TABLE tezroq.monitor (dispatched timestamptz, stock bigint, journal bigint, oldest timestamptz);
CREATE FUNCTION tezroq.queue_counts(OUT queued bigint, OUT discarded bigint) LANGUAGE sql AS $$ SELECT 0,0 $$;
CREATE FUNCTION tezroq.stock_alerts() RETURNS bigint LANGUAGE sql AS $$ SELECT 0 $$;
