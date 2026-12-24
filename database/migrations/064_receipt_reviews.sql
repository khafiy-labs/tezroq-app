-- +goose NO TRANSACTION
-- +goose Up
-- One immutable decision per submitted attempt. Payment remains the sole money ledger.
CREATE TABLE tezroq.receipt_reviews (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 attempt_id uuid NOT NULL,
 reviewer_id uuid NOT NULL REFERENCES tezroq.users,
 decision text NOT NULL CHECK (decision IN ('accepted','rejected')),
 receipt_hash bytea NOT NULL CHECK (length(receipt_hash)=32),
 payment_id uuid,
 reference text,
 reason text,
 reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (organization_id,store_id,attempt_id),
 FOREIGN KEY (organization_id,store_id,attempt_id) REFERENCES tezroq.payment_attempts,
 FOREIGN KEY (organization_id,store_id,payment_id) REFERENCES tezroq.payments,
 CHECK ((decision='accepted' AND payment_id IS NOT NULL AND reference IS NOT NULL AND length(reference) BETWEEN 1 AND 128 AND reason IS NULL)
     OR (decision='rejected' AND payment_id IS NULL AND reference IS NULL AND reason IS NOT NULL AND length(reason) BETWEEN 1 AND 500))
);
CREATE UNIQUE INDEX CONCURRENTLY receipt_reviews_paid_hash ON tezroq.receipt_reviews(organization_id,store_id,receipt_hash) WHERE decision='accepted';
CREATE UNIQUE INDEX CONCURRENTLY receipt_reviews_payment ON tezroq.receipt_reviews(organization_id,store_id,payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX CONCURRENTLY pending_receipt_queue ON tezroq.payment_attempts(organization_id,store_id,submitted_at,id) WHERE status='pending_review' AND receipt_id IS NOT NULL;
REVOKE ALL ON tezroq.receipt_reviews FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.receipt_reviews TO tezroq_api;
GRANT UPDATE(reason) ON tezroq.payment_attempts TO tezroq_api;
ALTER TABLE tezroq.receipt_reviews ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.receipt_reviews USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid);
-- +goose Down
-- The table is immutable financial audit evidence. An empty migration can be
-- reverted, but an existing financial decision must never be discarded.
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.receipt_reviews IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.receipt_reviews NO FORCE ROW LEVEL SECURITY;
 IF EXISTS (SELECT FROM tezroq.receipt_reviews) THEN
  RAISE EXCEPTION 'receipt review audit exists; roll forward';
 END IF;
 DROP INDEX tezroq.pending_receipt_queue;
 REVOKE UPDATE(reason) ON tezroq.payment_attempts FROM tezroq_api;
 DROP TABLE tezroq.receipt_reviews;
END $$;
-- +goose StatementEnd
