-- +goose Up
-- One pickup lifecycle per order. Physical handover remains independent of
-- payment and order completion. No address, payment or customer data here.
CREATE TABLE tezroq.pickup_fulfillments (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, order_id uuid NOT NULL,
 ready_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 duration_minutes integer NOT NULL CHECK(duration_minutes BETWEEN 1 AND 525600),
 agreed_at timestamptz, due_at timestamptz NOT NULL,
 overdue_at timestamptz, handed_at timestamptz, handed_by uuid REFERENCES tezroq.users,
 cancelled_at timestamptz,
 PRIMARY KEY(organization_id,store_id,order_id),
 FOREIGN KEY(organization_id,store_id,order_id) REFERENCES tezroq.orders,
 CHECK((handed_at IS NULL)=(handed_by IS NULL)),
 CHECK(handed_at IS NULL OR cancelled_at IS NULL),
 CHECK(due_at>=ready_at)
);
COMMENT ON TABLE tezroq.pickup_fulfillments IS 'Pickup ready deadline, operator overdue task and immutable physical handover';
COMMENT ON COLUMN tezroq.pickup_fulfillments.duration_minutes IS 'Original agreed policy duration, not current store settings';
COMMENT ON COLUMN tezroq.pickup_fulfillments.overdue_at IS 'An open operator task; a rescheduled/cancelled/handed order is not overdue';
CREATE INDEX pickup_due ON tezroq.pickup_fulfillments(due_at,organization_id,store_id,order_id)
 WHERE handed_at IS NULL AND cancelled_at IS NULL AND overdue_at IS NULL;
REVOKE ALL ON tezroq.pickup_fulfillments FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE(agreed_at,due_at,overdue_at,handed_at,handed_by,cancelled_at) ON tezroq.pickup_fulfillments TO tezroq_api;
GRANT SELECT(organization_id,store_id,order_id,due_at,overdue_at,handed_at,cancelled_at),UPDATE(overdue_at) ON tezroq.pickup_fulfillments TO tezroq_worker;
ALTER TABLE tezroq.pickup_fulfillments ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.pickup_fulfillments USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY due ON tezroq.pickup_fulfillments FOR SELECT TO tezroq_worker USING(
 handed_at IS NULL AND cancelled_at IS NULL AND overdue_at IS NULL AND due_at<=statement_timestamp());
-- +goose Down
-- Physical handover is business evidence. Never discard a populated table.
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.pickup_fulfillments IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.pickup_fulfillments NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.pickup_fulfillments) THEN RAISE EXCEPTION 'pickup evidence exists; roll forward'; END IF;
 DROP TABLE tezroq.pickup_fulfillments;
END $$;
-- +goose StatementEnd
