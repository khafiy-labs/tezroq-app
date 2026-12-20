-- +goose Up
CREATE TABLE tezroq.customers (
 organization_id uuid NOT NULL REFERENCES tezroq.organizations,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 display_name text NOT NULL CHECK(btrim(display_name)<>''),
 source text NOT NULL CHECK(btrim(source)<>''),
 tags text[] NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,id)
);
COMMENT ON COLUMN tezroq.customers.source IS 'Acquisition channel at profile creation';
CREATE INDEX customers_recent ON tezroq.customers(organization_id,created_at DESC,id DESC);

CREATE TABLE tezroq.customer_channels (
 organization_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('phone','contact')),
 value text NOT NULL CHECK(btrim(value)<>'' AND (kind!='phone' OR value ~ '^[+][1-9][0-9]{7,14}$')),
 PRIMARY KEY(organization_id,customer_id,kind,value),
 FOREIGN KEY(organization_id,customer_id) REFERENCES tezroq.customers
);
COMMENT ON COLUMN tezroq.customer_channels.value IS 'International phone or free-form checkout contact, never an identity key';
CREATE TABLE tezroq.addresses (
 organization_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 address text NOT NULL CHECK(btrim(address)<>''),
 PRIMARY KEY(organization_id,customer_id,id),
 FOREIGN KEY(organization_id,customer_id) REFERENCES tezroq.customers
);
CREATE TABLE tezroq.consents (
 organization_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 purpose text NOT NULL CHECK(btrim(purpose)<>''),
 granted boolean NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(organization_id,customer_id,purpose,recorded_at),
 FOREIGN KEY(organization_id,customer_id) REFERENCES tezroq.customers
);
CREATE TABLE tezroq.customer_orders (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 order_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(organization_id,store_id,order_id),
 FOREIGN KEY(organization_id,store_id,order_id) REFERENCES tezroq.orders,
 FOREIGN KEY(organization_id,customer_id) REFERENCES tezroq.customers
);
COMMENT ON COLUMN tezroq.customer_orders.customer_id IS 'Purchaser, independent of delivery recipient';
CREATE INDEX customer_history ON tezroq.customer_orders(organization_id,store_id,customer_id,created_at DESC,order_id DESC);

REVOKE ALL ON tezroq.customers FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.customers TO tezroq_api;
ALTER TABLE tezroq.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.customers USING (organization_id=nullif(current_setting('app.organization_id',true),'')::uuid);

REVOKE ALL ON tezroq.customer_channels FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.customer_channels TO tezroq_api;
ALTER TABLE tezroq.customer_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.customer_channels FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.customer_channels USING (organization_id=nullif(current_setting('app.organization_id',true),'')::uuid);

REVOKE ALL ON tezroq.addresses FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.addresses TO tezroq_api;
ALTER TABLE tezroq.addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.addresses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.addresses USING (organization_id=nullif(current_setting('app.organization_id',true),'')::uuid);

REVOKE ALL ON tezroq.consents FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.consents TO tezroq_api;
ALTER TABLE tezroq.consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.consents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.consents USING (organization_id=nullif(current_setting('app.organization_id',true),'')::uuid);

REVOKE ALL ON tezroq.customer_orders FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.customer_orders TO tezroq_api;
ALTER TABLE tezroq.customer_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.customer_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.customer_orders USING (organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);

-- +goose Down
DROP TABLE tezroq.customer_orders, tezroq.consents, tezroq.addresses, tezroq.customer_channels, tezroq.customers;
