-- +goose NO TRANSACTION
-- +goose Up
CREATE TABLE tezroq.calendar_slots (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 starts_at timestamptz NOT NULL,
 capacity bigint NOT NULL CHECK(capacity>0),
 revision bigint NOT NULL DEFAULT 0,
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores(organization_id,id)
);
ALTER TABLE tezroq.calendar_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.calendar_slots FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.calendar_slots USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);
REVOKE ALL ON tezroq.calendar_slots FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE(revision) ON tezroq.calendar_slots TO tezroq_api;

ALTER TABLE tezroq.reservations
 ADD COLUMN slot_id uuid,
 ADD COLUMN slot_units bigint,
 ADD CONSTRAINT reservation_units CHECK ((slot_id IS NULL)=(slot_units IS NULL) AND slot_units>0) NOT VALID,
 ADD CONSTRAINT reservation_slot FOREIGN KEY(organization_id,store_id,slot_id) REFERENCES tezroq.calendar_slots NOT VALID;
ALTER TABLE tezroq.reservations VALIDATE CONSTRAINT reservation_units;
ALTER TABLE tezroq.reservations VALIDATE CONSTRAINT reservation_slot;
CREATE INDEX CONCURRENTLY reservations_slot ON tezroq.reservations(organization_id,store_id,slot_id)
 WHERE slot_id IS NOT NULL AND status<>'released';

-- +goose Down
ALTER TABLE tezroq.reservations DROP COLUMN slot_units, DROP COLUMN slot_id;
DROP TABLE tezroq.calendar_slots;
