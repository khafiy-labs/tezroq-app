-- +goose Up
CREATE TABLE tezroq.reservations (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL,
 batch_hash bytea NOT NULL,
 expires_at timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','confirmed','released')),
 PRIMARY KEY(organization_id,store_id,id),
 UNIQUE(organization_id,store_id,actor_id,batch_hash),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores(organization_id,id)
);
COMMENT ON COLUMN tezroq.reservations.expires_at IS 'Database deadline for unconfirmed holds';
COMMENT ON COLUMN tezroq.reservations.batch_hash IS 'Canonical line set for retry detection';
CREATE INDEX reservations_due ON tezroq.reservations(expires_at,id) WHERE status='active';

CREATE TABLE tezroq.reservation_items (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 reservation_id uuid NOT NULL,
 movement_id uuid NOT NULL,
 PRIMARY KEY(organization_id,store_id,movement_id),
 FOREIGN KEY(organization_id,store_id,reservation_id) REFERENCES tezroq.reservations,
 FOREIGN KEY(organization_id,store_id,movement_id) REFERENCES tezroq.stock_movements
);
COMMENT ON COLUMN tezroq.reservation_items.movement_id IS 'Original immutable reserve movement with warehouse, variant and units';
CREATE INDEX reservation_lines ON tezroq.reservation_items(organization_id,store_id,reservation_id);
REVOKE ALL ON tezroq.reservations,tezroq.reservation_items FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.reservations,tezroq.reservation_items TO tezroq_api;
GRANT SELECT ON tezroq.reservations,tezroq.reservation_items,tezroq.stock_movements,tezroq.stock_balances TO tezroq_worker;
GRANT UPDATE(status) ON tezroq.reservations TO tezroq_worker;
GRANT UPDATE(reserved) ON tezroq.stock_balances TO tezroq_worker;
GRANT INSERT ON tezroq.stock_movements TO tezroq_worker;
ALTER TABLE tezroq.reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.reservations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.reservations USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);
CREATE POLICY due ON tezroq.reservations FOR SELECT TO tezroq_worker USING (status='active' AND expires_at<=statement_timestamp());
ALTER TABLE tezroq.reservation_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.reservation_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.reservation_items USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);

-- +goose Down
REVOKE SELECT,INSERT ON tezroq.stock_movements FROM tezroq_worker;
REVOKE SELECT,UPDATE(reserved) ON tezroq.stock_balances FROM tezroq_worker;
DROP TABLE tezroq.reservation_items,tezroq.reservations;
