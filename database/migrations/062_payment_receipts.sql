-- +goose NO TRANSACTION
-- +goose Up
-- The proof that a buyer sends for one attempt. It never means that money came.
ALTER TABLE tezroq.payment_attempts ADD receipt_id uuid, ADD receipt_hash bytea, ADD submitted_at timestamptz, ADD reason text;
COMMENT ON COLUMN tezroq.payment_attempts.receipt_id IS 'Private image of the buyer in tezroq.media';
COMMENT ON COLUMN tezroq.payment_attempts.receipt_hash IS 'SHA-256 of the image. A repeated upload of the same file finds its attempt';
COMMENT ON COLUMN tezroq.payment_attempts.reason IS 'Why the store refused the receipt. The buyer reads it';
ALTER TABLE tezroq.payment_attempts ADD CONSTRAINT attempt_receipt CHECK (
 (receipt_id IS NULL)=(receipt_hash IS NULL) AND (receipt_id IS NULL)=(submitted_at IS NULL)
 AND (receipt_hash IS NULL OR length(receipt_hash)=32)) NOT VALID;
ALTER TABLE tezroq.payment_attempts VALIDATE CONSTRAINT attempt_receipt;
ALTER TABLE tezroq.payment_attempts ADD CONSTRAINT attempt_reason CHECK (reason IS NULL OR status='rejected' AND length(reason) BETWEEN 1 AND 500) NOT VALID;
ALTER TABLE tezroq.payment_attempts VALIDATE CONSTRAINT attempt_reason;
ALTER TABLE tezroq.payment_attempts ADD CONSTRAINT attempt_media FOREIGN KEY (organization_id,store_id,receipt_id) REFERENCES tezroq.media NOT VALID;
ALTER TABLE tezroq.payment_attempts VALIDATE CONSTRAINT attempt_media;
-- One image belongs to one attempt. The index also serves the foreign key.
CREATE UNIQUE INDEX CONCURRENTLY attempt_receipt_media ON tezroq.payment_attempts(organization_id,store_id,receipt_id) WHERE receipt_id IS NOT NULL;
-- The buyer flow never writes reason. The review of the store gets that right.
GRANT UPDATE(receipt_id,receipt_hash,submitted_at) ON tezroq.payment_attempts TO tezroq_api;

-- +goose Down
DROP INDEX CONCURRENTLY tezroq.attempt_receipt_media;
ALTER TABLE tezroq.payment_attempts DROP CONSTRAINT attempt_media, DROP CONSTRAINT attempt_reason, DROP CONSTRAINT attempt_receipt,
 DROP receipt_id, DROP receipt_hash, DROP submitted_at, DROP reason;
