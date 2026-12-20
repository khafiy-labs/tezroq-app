-- +goose Up
CREATE TABLE tezroq.orders (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL REFERENCES tezroq.users,
 request_key text NOT NULL,
 request_hash bytea NOT NULL,
 reservation_id uuid NOT NULL,
 contact text NOT NULL,
 media_ids uuid[] NOT NULL DEFAULT '{}',
 currency text NOT NULL,
 total bigint NOT NULL CHECK(total>=0),
 status text NOT NULL DEFAULT 'pending',
 PRIMARY KEY(organization_id,store_id,id),
 UNIQUE(organization_id,store_id,actor_id,request_key),
 UNIQUE(organization_id,store_id,reservation_id),
 FOREIGN KEY(organization_id,store_id,reservation_id) REFERENCES tezroq.reservations
);
CREATE TABLE tezroq.order_history (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 order_id uuid NOT NULL,
 version bigint NOT NULL,
 actor_id uuid NOT NULL REFERENCES tezroq.users,
 status text NOT NULL,
 reason text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(organization_id,store_id,order_id,version),
 FOREIGN KEY(organization_id,store_id,order_id) REFERENCES tezroq.orders
);
REVOKE ALL ON tezroq.orders,tezroq.order_history FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.orders,tezroq.order_history TO tezroq_api;
ALTER TABLE tezroq.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.orders USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);
ALTER TABLE tezroq.order_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.order_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.order_history USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);
ALTER TABLE tezroq.outbox ADD COLUMN order_id uuid, ADD FOREIGN KEY(organization_id,store_id,order_id) REFERENCES tezroq.orders;
GRANT INSERT(order_id) ON tezroq.outbox TO tezroq_api;

-- +goose Down
ALTER TABLE tezroq.outbox DROP COLUMN order_id;
DROP TABLE tezroq.order_history,tezroq.orders;
