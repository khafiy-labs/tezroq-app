-- +goose NO TRANSACTION
-- +goose Up
-- One transaction of a payment provider for an attempt. It is not a receipt:
-- only a row in tezroq.payments means that the store has the money. The method
-- CLICK stays off: payment_method_usable still refuses to enable it.
CREATE TABLE tezroq.provider_transactions (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id bigint GENERATED ALWAYS AS IDENTITY,
 provider text NOT NULL CHECK (provider IN ('click')),
 transaction_ref text NOT NULL CHECK (length(transaction_ref) BETWEEN 1 AND 100),
 attempt_id uuid NOT NULL,
 state text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared','paid','cancelled')),
 payment_id uuid,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (organization_id,store_id,id),
 UNIQUE (organization_id,store_id,provider,transaction_ref),
 FOREIGN KEY (organization_id,store_id,attempt_id) REFERENCES tezroq.payment_attempts,
 FOREIGN KEY (organization_id,store_id,payment_id) REFERENCES tezroq.payments,
 CHECK ((state='paid')=(payment_id IS NOT NULL))
);
COMMENT ON COLUMN tezroq.provider_transactions.id IS 'merchant_prepare_id and merchant_confirm_id of CLICK, which must be a number';
CREATE UNIQUE INDEX CONCURRENTLY paid_provider_attempt ON tezroq.provider_transactions(organization_id,store_id,attempt_id) WHERE state='paid';
REVOKE ALL ON tezroq.provider_transactions FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE(state,payment_id,updated_at) ON tezroq.provider_transactions TO tezroq_api;
ALTER TABLE tezroq.provider_transactions ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.provider_transactions USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);

-- The money of CLICK has its own account in the journal.
ALTER TABLE tezroq.payments DROP CONSTRAINT payments_method_check,
 ADD CONSTRAINT payments_method_check CHECK (method IN ('cash','bank','fake','click')) NOT VALID;
ALTER TABLE tezroq.payments VALIDATE CONSTRAINT payments_method_check;
ALTER TABLE tezroq.disbursements DROP CONSTRAINT disbursements_register_check,
 ADD CONSTRAINT disbursements_register_check CHECK (register IN ('cash','bank','fake','click')) NOT VALID;
ALTER TABLE tezroq.disbursements VALIDATE CONSTRAINT disbursements_register_check;

-- +goose Down
-- Transactions of a provider are financial evidence. Only an unused table goes.
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.provider_transactions IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.provider_transactions NO FORCE ROW LEVEL SECURITY;
 IF EXISTS (SELECT FROM tezroq.provider_transactions) THEN
  RAISE EXCEPTION 'provider transactions exist; roll forward';
 END IF;
 ALTER TABLE tezroq.disbursements DROP CONSTRAINT disbursements_register_check,
  ADD CONSTRAINT disbursements_register_check CHECK (register IN ('cash','bank','fake'));
 ALTER TABLE tezroq.payments DROP CONSTRAINT payments_method_check,
  ADD CONSTRAINT payments_method_check CHECK (method IN ('cash','bank','fake'));
 DROP TABLE tezroq.provider_transactions;
END $$;
-- +goose StatementEnd
