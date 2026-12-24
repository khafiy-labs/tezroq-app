-- +goose NO TRANSACTION
-- +goose Up
-- The point belongs to one revision of the address, so an edited address never
-- keeps the point of the old one. NULL means that nobody confirmed a point. The
-- previous API copies a revision without the point, which is the safe answer.
ALTER TABLE tezroq.order_history ADD COLUMN location jsonb;
ALTER TABLE tezroq.addresses ADD COLUMN location jsonb;
ALTER TABLE tezroq.recipients ADD COLUMN location jsonb;
COMMENT ON COLUMN tezroq.order_history.location IS 'Delivery point that a person confirmed: lat, lng, source, accuracy (GPS only, meters) and confirmed_at. It comes from a client and does not prove a real place. Never log it';
COMMENT ON COLUMN tezroq.addresses.location IS 'Point of the saved address, as in order_history. The buyer saved it for the next order';
COMMENT ON COLUMN tezroq.recipients.location IS 'Point of the address of this person, as in order_history';

ALTER TABLE tezroq.order_history ADD CONSTRAINT history_location CHECK (location IS NULL OR (
 (location->>'lat')::float8 BETWEEN -90 AND 90 AND (location->>'lng')::float8 BETWEEN -180 AND 180
 AND NOT ((location->>'lat')::float8=0 AND (location->>'lng')::float8=0) AND location->>'confirmed_at' IS NOT NULL
 AND (location->>'source'='gps' OR location->>'source'='manual' AND location->'accuracy' IS NULL)) IS TRUE) NOT VALID;
ALTER TABLE tezroq.order_history VALIDATE CONSTRAINT history_location;
ALTER TABLE tezroq.addresses ADD CONSTRAINT address_location CHECK (location IS NULL OR (
 (location->>'lat')::float8 BETWEEN -90 AND 90 AND (location->>'lng')::float8 BETWEEN -180 AND 180
 AND NOT ((location->>'lat')::float8=0 AND (location->>'lng')::float8=0) AND location->>'confirmed_at' IS NOT NULL
 AND (location->>'source'='gps' OR location->>'source'='manual' AND location->'accuracy' IS NULL)) IS TRUE) NOT VALID;
ALTER TABLE tezroq.addresses VALIDATE CONSTRAINT address_location;
ALTER TABLE tezroq.recipients ADD CONSTRAINT recipient_location CHECK (location IS NULL OR (
 (location->>'lat')::float8 BETWEEN -90 AND 90 AND (location->>'lng')::float8 BETWEEN -180 AND 180
 AND NOT ((location->>'lat')::float8=0 AND (location->>'lng')::float8=0) AND location->>'confirmed_at' IS NOT NULL
 AND (location->>'source'='gps' OR location->>'source'='manual' AND location->'accuracy' IS NULL)) IS TRUE) NOT VALID;
ALTER TABLE tezroq.recipients VALIDATE CONSTRAINT recipient_location;
GRANT UPDATE(location) ON tezroq.addresses,tezroq.recipients TO tezroq_api;

-- +goose Down
-- Keep this schema for an application rollback. The block is atomic, so a
-- refusal also restores the row security.
-- +goose StatementBegin
DO $$
BEGIN
 ALTER TABLE tezroq.order_history NO FORCE ROW LEVEL SECURITY;
 ALTER TABLE tezroq.addresses NO FORCE ROW LEVEL SECURITY;
 ALTER TABLE tezroq.recipients NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.order_history WHERE location IS NOT NULL) OR EXISTS(SELECT FROM tezroq.addresses WHERE location IS NOT NULL)
 OR EXISTS(SELECT FROM tezroq.recipients WHERE location IS NOT NULL) THEN
  RAISE EXCEPTION 'refusing to roll back confirmed delivery locations';
 END IF;
 ALTER TABLE tezroq.order_history DROP COLUMN location, FORCE ROW LEVEL SECURITY;
 ALTER TABLE tezroq.addresses DROP COLUMN location, FORCE ROW LEVEL SECURITY;
 ALTER TABLE tezroq.recipients DROP COLUMN location, FORCE ROW LEVEL SECURITY;
END $$;
-- +goose StatementEnd
