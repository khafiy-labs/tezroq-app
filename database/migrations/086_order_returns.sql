-- +goose Up
CREATE TABLE tezroq.order_returns (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, order_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(), line_no integer NOT NULL CHECK(line_no>0),
 quantity numeric(20,6) NOT NULL CHECK(quantity>0), amount_minor bigint NOT NULL CHECK(amount_minor>=0),
 actor_id uuid NOT NULL REFERENCES tezroq.users, reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 request_key text NOT NULL CHECK(length(request_key) BETWEEN 1 AND 128), request_hash bytea NOT NULL CHECK(length(request_hash)=32),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 received_at timestamptz, received_by uuid REFERENCES tezroq.users, warehouse_id uuid,
 good_quantity numeric(20,6) CHECK(good_quantity>=0 AND good_quantity<=quantity),
 receive_key text, receive_hash bytea CHECK(receive_hash IS NULL OR length(receive_hash)=32),
 PRIMARY KEY(organization_id,store_id,id),
 UNIQUE(organization_id,store_id,actor_id,request_key),
 UNIQUE(organization_id,store_id,received_by,receive_key),
 FOREIGN KEY(organization_id,store_id,order_id,line_no) REFERENCES tezroq.order_items,
 FOREIGN KEY(organization_id,store_id,warehouse_id) REFERENCES tezroq.warehouses,
 CHECK((received_at IS NULL)=(received_by IS NULL) AND (received_at IS NULL)=(warehouse_id IS NULL)
 AND (received_at IS NULL)=(good_quantity IS NULL) AND (received_at IS NULL)=(receive_key IS NULL)
 AND (received_at IS NULL)=(receive_hash IS NULL))
);
COMMENT ON TABLE tezroq.order_returns IS 'Approved line quantity and frozen net return value; physical receiving and cash refund are separate actions';
COMMENT ON COLUMN tezroq.order_returns.amount_minor IS 'Cumulative half-up share of original line gross minus discount, excluding delivery';
COMMENT ON COLUMN tezroq.order_returns.good_quantity IS 'Physically received resellable quantity; damaged units never restock';
REVOKE ALL ON tezroq.order_returns FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.order_returns TO tezroq_api;
GRANT UPDATE(received_at,received_by,warehouse_id,good_quantity,receive_key,receive_hash) ON tezroq.order_returns TO tezroq_api;
ALTER TABLE tezroq.order_returns ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.order_returns USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY receive_once ON tezroq.order_returns AS RESTRICTIVE FOR UPDATE USING(received_at IS NULL) WITH CHECK(received_at IS NOT NULL);
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.order_returns IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.order_returns NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.order_returns) THEN RAISE EXCEPTION 'approved return evidence exists; roll forward'; END IF;
 DROP TABLE tezroq.order_returns;
END $$;
-- +goose StatementEnd
