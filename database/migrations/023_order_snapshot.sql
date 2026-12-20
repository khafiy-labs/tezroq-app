-- +goose Up
-- Null metadata identifies legacy orders whose original terms are unknown.
ALTER TABLE tezroq.orders
 ADD source text CHECK(source IN ('manual','buyer')),
 ADD policy_version bigint CHECK(policy_version>=0),
 ADD pricing_revision text,
 ADD branch_id uuid;
ALTER TABLE tezroq.order_history ADD address text, ADD edit_key text, ADD edit_hash bytea,
 ADD UNIQUE(organization_id,store_id,actor_id,edit_key);

-- Frozen catalog attributes and server-calculated minor units per checkout line.
CREATE TABLE tezroq.order_items (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 order_id uuid NOT NULL,
 line_no integer NOT NULL CHECK(line_no>0),
 variant_id uuid NOT NULL,
 name text NOT NULL,
 sku text NOT NULL,
 combination text[] NOT NULL,
 cost_minor bigint CHECK(cost_minor>=0),
 unit text NOT NULL,
 quantity numeric NOT NULL CHECK(quantity>0),
 selected_fields text[] NOT NULL,
 unit_price bigint NOT NULL CHECK(unit_price>=0),
 gross bigint NOT NULL CHECK(gross>=0),
 discount bigint NOT NULL CHECK(discount BETWEEN 0 AND gross),
 PRIMARY KEY(organization_id,store_id,order_id,line_no),
 FOREIGN KEY(organization_id,store_id,order_id) REFERENCES tezroq.orders
);
REVOKE ALL ON tezroq.order_items FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.order_items TO tezroq_api;
ALTER TABLE tezroq.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.order_items USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);
-- +goose Down
DROP TABLE tezroq.order_items;
ALTER TABLE tezroq.order_history DROP address, DROP edit_key, DROP edit_hash;
ALTER TABLE tezroq.orders DROP source, DROP policy_version, DROP pricing_revision, DROP branch_id;
