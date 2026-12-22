-- +goose Up
-- Links a verified Telegram account to its purchaser profile in one
-- organization. Every organization gets a separate user, so orders of one
-- person are never related across tenants.
CREATE TABLE tezroq.buyers (
 organization_id uuid NOT NULL,
 telegram_id text NOT NULL CHECK(telegram_id ~ '^[1-9][0-9]{0,18}$'),
 user_id uuid NOT NULL UNIQUE REFERENCES tezroq.users,
 customer_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,telegram_id),
 FOREIGN KEY(organization_id,customer_id) REFERENCES tezroq.customers
);
COMMENT ON COLUMN tezroq.buyers.telegram_id IS 'User ID from signed Mini App data, never from a request body';
COMMENT ON COLUMN tezroq.buyers.user_id IS 'Actor of the buyer orders. It has no membership and cannot log in';
REVOKE ALL ON tezroq.buyers FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.buyers TO tezroq_api;
ALTER TABLE tezroq.buyers ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.buyers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.buyers USING (organization_id=nullif(current_setting('app.organization_id',true),'')::uuid);

ALTER TABLE tezroq.orders ADD recipient_name text;
COMMENT ON COLUMN tezroq.orders.recipient_name IS 'Person who receives the order when it is not the purchaser. Includes the phone for pickup';

-- +goose Down
ALTER TABLE tezroq.orders DROP recipient_name;
DROP TABLE tezroq.buyers;
