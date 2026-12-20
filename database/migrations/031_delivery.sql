-- +goose Up
ALTER TABLE tezroq.orders
 ADD recipient_phone text,
 ADD delivery_zone text,
 ADD delivery_minor bigint NOT NULL DEFAULT 0,
 ADD CONSTRAINT delivery_snapshot CHECK (
 delivery_minor BETWEEN 0 AND total AND
 ((recipient_phone IS NULL AND delivery_zone IS NULL AND delivery_minor=0)
 OR (recipient_phone IS NOT NULL AND recipient_phone ~ '^[+][0-9]{8,15}$')));
COMMENT ON COLUMN tezroq.orders.recipient_phone IS 'Delivery contact only. NULL for pickup or legacy orders';
COMMENT ON COLUMN tezroq.orders.delivery_zone IS 'Selected zone, NULL for flat rate or pickup';
COMMENT ON COLUMN tezroq.orders.delivery_minor IS 'Confirmed fee included in total, in order currency minor units';

-- +goose Down
ALTER TABLE tezroq.orders DROP CONSTRAINT delivery_snapshot,
 DROP recipient_phone, DROP delivery_zone, DROP delivery_minor;
