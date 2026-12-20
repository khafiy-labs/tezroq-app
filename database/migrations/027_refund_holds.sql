-- +goose Up
-- PostgreSQL requires an UPDATE privilege for FOR UPDATE. Keep receipts immutable.
GRANT UPDATE(id) ON tezroq.payments TO tezroq_api;
CREATE POLICY immutable_receipt ON tezroq.payments AS RESTRICTIVE FOR UPDATE WITH CHECK(false);

CREATE TABLE tezroq.refund_holds (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, payment_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL REFERENCES tezroq.users,
 source text NOT NULL CHECK(length(source) BETWEEN 1 AND 128),
 reason text NOT NULL CHECK(btrim(reason)<>''),
 amount_minor bigint NOT NULL CHECK(amount_minor>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(organization_id,store_id,source),
 FOREIGN KEY(organization_id,store_id,payment_id) REFERENCES tezroq.payments
);
CREATE INDEX held_payment ON tezroq.refund_holds(organization_id,store_id,payment_id);
REVOKE ALL ON tezroq.refund_holds FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.refund_holds TO tezroq_api;
ALTER TABLE tezroq.refund_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.refund_holds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.refund_holds USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);
-- +goose Down
DROP TABLE tezroq.refund_holds;
DROP POLICY immutable_receipt ON tezroq.payments;
REVOKE UPDATE(id) ON tezroq.payments FROM tezroq_api;
