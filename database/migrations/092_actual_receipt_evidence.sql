-- +goose Up
-- Immutable verified reconciliation evidence uses the same money ledger.
-- Existing ordinary receipts need no backfill.
ALTER TABLE tezroq.payments ADD COLUMN actual_reason text, ADD COLUMN expected_now_minor bigint, ADD COLUMN order_status_at_receipt text;
ALTER TABLE tezroq.payments ADD CONSTRAINT actual_receipt_evidence CHECK(
 (actual_reason IS NULL AND expected_now_minor IS NULL AND order_status_at_receipt IS NULL)
 OR (actual_reason IS NOT NULL AND length(actual_reason) BETWEEN 1 AND 500 AND expected_now_minor IS NOT NULL AND expected_now_minor>=0
     AND order_status_at_receipt IS NOT NULL AND order_status_at_receipt IN ('pending','confirmed','processing','ready','completed','cancelled') AND method IN ('bank','cash'))
) NOT VALID;
ALTER TABLE tezroq.payments VALIDATE CONSTRAINT actual_receipt_evidence;
COMMENT ON COLUMN tezroq.payments.actual_reason IS 'Operator-verified actual bank or cash receipt; not a payment attempt or provider callback';
COMMENT ON COLUMN tezroq.payments.expected_now_minor IS 'Amount required immediately before the actual receipt was recorded';
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.payments IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.payments NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.payments WHERE actual_reason IS NOT NULL) THEN
  RAISE EXCEPTION 'actual receipt reconciliation evidence exists; roll forward';
 END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE tezroq.payments DROP CONSTRAINT actual_receipt_evidence, DROP COLUMN actual_reason,DROP COLUMN expected_now_minor,DROP COLUMN order_status_at_receipt;
ALTER TABLE tezroq.payments FORCE ROW LEVEL SECURITY;
