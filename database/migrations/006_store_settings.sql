-- +goose Up
-- Public slug is unique across all tenants; locale settings live on the store.
-- ADD COLUMN with a volatile default fills existing rows without RLS.
ALTER TABLE tezroq.stores
    ADD COLUMN slug text NOT NULL
        DEFAULT 'store-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)
        CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])$' AND slug !~ '--'),
    ADD COLUMN time_zone text NOT NULL DEFAULT 'Asia/Tashkent',
    ADD COLUMN locale text NOT NULL DEFAULT 'uz-Latn' CHECK (locale IN ('uz-Latn', 'ru')),
    ADD COLUMN currency text NOT NULL DEFAULT 'UZS' CHECK (currency ~ '^[A-Z]{3}$');
CREATE UNIQUE INDEX stores_slug ON tezroq.stores (slug);
COMMENT ON COLUMN tezroq.stores.slug IS 'Global public store address, lowercase';
COMMENT ON COLUMN tezroq.stores.time_zone IS 'IANA zone for local business dates';
COMMENT ON COLUMN tezroq.stores.locale IS 'Default interface language: uz-Latn or ru';
COMMENT ON COLUMN tezroq.stores.currency IS 'ISO 4217 code for prices and money';

-- Reject unknown IANA zones; AT TIME ZONE raises for invalid names.
-- +goose StatementBegin
CREATE FUNCTION tezroq.check_store_time_zone() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    PERFORM now() AT TIME ZONE NEW.time_zone;
    RETURN NEW;
EXCEPTION WHEN invalid_parameter_value THEN
    RAISE EXCEPTION 'unknown time zone' USING ERRCODE = 'check_violation', COLUMN = 'time_zone';
END
$$;
-- +goose StatementEnd
CREATE TRIGGER store_time_zone BEFORE INSERT OR UPDATE OF time_zone ON tezroq.stores
    FOR EACH ROW EXECUTE FUNCTION tezroq.check_store_time_zone();
REVOKE EXECUTE ON FUNCTION tezroq.check_store_time_zone() FROM tezroq_api, tezroq_worker, PUBLIC;

GRANT UPDATE (slug, time_zone, locale, currency) ON tezroq.stores TO tezroq_api;

-- The active store belongs to the session. Both columns are set or neither.
ALTER TABLE tezroq.sessions
    ADD COLUMN organization_id uuid,
    ADD COLUMN store_id uuid,
    ADD CONSTRAINT sessions_store_pair CHECK ((organization_id IS NULL) = (store_id IS NULL)),
    ADD CONSTRAINT sessions_store FOREIGN KEY (organization_id, store_id)
        REFERENCES tezroq.stores ON DELETE SET NULL;

-- A seller may list its own memberships and their stores without a tenant
-- context. app.user_id is set with set_config(..., true) per transaction.
CREATE POLICY member ON tezroq.memberships FOR SELECT USING (
    user_id = nullif(current_setting('app.user_id', true), '')::uuid
);
CREATE POLICY member ON tezroq.stores FOR SELECT USING (
    EXISTS (
        SELECT FROM tezroq.memberships m
        WHERE m.organization_id = stores.organization_id
          AND m.store_id = stores.id
          AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
    )
);

-- +goose Down
DROP POLICY member ON tezroq.stores;
DROP POLICY member ON tezroq.memberships;
ALTER TABLE tezroq.sessions DROP CONSTRAINT sessions_store, DROP CONSTRAINT sessions_store_pair,
    DROP COLUMN store_id, DROP COLUMN organization_id;
REVOKE UPDATE (slug, time_zone, locale, currency) ON tezroq.stores FROM tezroq_api;
DROP TRIGGER store_time_zone ON tezroq.stores;
DROP FUNCTION tezroq.check_store_time_zone();
DROP INDEX tezroq.stores_slug;
ALTER TABLE tezroq.stores DROP COLUMN currency, DROP COLUMN locale, DROP COLUMN time_zone, DROP COLUMN slug;
