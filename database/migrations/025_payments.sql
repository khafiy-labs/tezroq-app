-- +goose Up
-- Immutable receipts. Manual source is the operator's reference, fake source
-- is the signed merchant transaction. Amount is in order currency minor units.
CREATE TABLE tezroq.payments (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 order_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES tezroq.users,
 method text NOT NULL CHECK(method IN ('cash','bank','fake')),
 source text NOT NULL CHECK(length(source) BETWEEN 1 AND 128),
 request_key text NOT NULL CHECK(length(request_key) BETWEEN 1 AND 128),
 currency text NOT NULL CHECK(currency <> ''),
 amount_minor bigint NOT NULL CHECK(amount_minor > 0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id,order_id) REFERENCES tezroq.orders,
 UNIQUE(organization_id,store_id,method,source)
);
CREATE UNIQUE INDEX manual_request ON tezroq.payments(organization_id,store_id,actor_id,request_key) WHERE method <> 'fake';
CREATE INDEX order_receipts ON tezroq.payments(organization_id,store_id,order_id);
CREATE INDEX recent_receipts ON tezroq.payments(organization_id,store_id,created_at DESC,id DESC);
REVOKE ALL ON tezroq.payments FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.payments TO tezroq_api;
ALTER TABLE tezroq.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.payments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.payments USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);
-- +goose Down
DROP TABLE tezroq.payments;
