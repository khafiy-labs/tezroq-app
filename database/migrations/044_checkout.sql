-- +goose Up
-- Server price book keyed by option ID, in variant currency minor units.
ALTER TABLE tezroq.variants ADD extras jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(extras)='object');
GRANT UPDATE(extras) ON tezroq.variants TO tezroq_api;
-- Keep cancelled holds for replay protection.
ALTER TABLE tezroq.refund_holds ADD cancelled_at timestamptz;
GRANT UPDATE(cancelled_at) ON tezroq.refund_holds TO tezroq_api;
GRANT UPDATE(reservation_id) ON tezroq.orders TO tezroq_api;

-- +goose Down
REVOKE UPDATE(reservation_id) ON tezroq.orders FROM tezroq_api;
ALTER TABLE tezroq.refund_holds DROP cancelled_at;
ALTER TABLE tezroq.variants DROP extras;
