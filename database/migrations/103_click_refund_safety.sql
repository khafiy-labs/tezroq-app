-- +goose NO TRANSACTION
-- +goose Up
-- Keep legacy unbound sandbox transactions visible but never guess their account.
ALTER TABLE tezroq.provider_transactions ADD COLUMN merchant_ref text,
 ADD COLUMN service_ref text, ADD COLUMN branch_ref uuid,
 ADD CONSTRAINT provider_account_snapshot CHECK (
 (merchant_ref IS NULL AND service_ref IS NULL AND branch_ref IS NULL)
 OR (merchant_ref ~ '^[0-9]{1,20}$' AND service_ref ~ '^[0-9]{1,20}$'
 AND merchant_ref IS NOT NULL AND service_ref IS NOT NULL AND branch_ref IS NOT NULL)) NOT VALID;
ALTER TABLE tezroq.provider_transactions VALIDATE CONSTRAINT provider_account_snapshot;
CREATE UNIQUE INDEX CONCURRENTLY provider_account_transaction ON tezroq.provider_transactions(provider,merchant_ref,service_ref,transaction_ref) WHERE merchant_ref IS NOT NULL;
ALTER TABLE tezroq.refund_holds ADD COLUMN provider_hold boolean NOT NULL DEFAULT false,
 ADD COLUMN provider_dispatched_at timestamptz,
 ADD CONSTRAINT dispatch_requires_provider CHECK(provider_hold OR provider_dispatched_at IS NULL) NOT VALID;
ALTER TABLE tezroq.refund_holds VALIDATE CONSTRAINT dispatch_requires_provider;
GRANT UPDATE(provider_dispatched_at) ON tezroq.refund_holds TO tezroq_api;
-- A claim cannot be reset, even through later SQL issued by the API role.
-- +goose StatementBegin
CREATE FUNCTION tezroq.protect_provider_refund_claim() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD.provider_hold AND (
  (OLD.provider_dispatched_at IS NOT NULL AND NEW.provider_dispatched_at IS DISTINCT FROM OLD.provider_dispatched_at)
  OR (OLD.cancelled_at IS NOT NULL AND NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at)
  OR (OLD.cancelled_at IS NOT NULL AND NEW.provider_dispatched_at IS DISTINCT FROM OLD.provider_dispatched_at)
 ) THEN RAISE EXCEPTION 'provider refund evidence is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER protect_provider_refund_claim BEFORE UPDATE ON tezroq.refund_holds
 FOR EACH ROW EXECUTE FUNCTION tezroq.protect_provider_refund_claim();
-- Audit only the evidence timestamps and provider flag, never the reason or IDs from the network.
CREATE TRIGGER audit_provider_refund AFTER INSERT OR UPDATE ON tezroq.refund_holds
 FOR EACH ROW WHEN (NEW.provider_hold)
 EXECUTE FUNCTION tezroq.record_change('provider_hold','provider_dispatched_at','cancelled_at');
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.provider_transactions,tezroq.refund_holds IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.provider_transactions NO FORCE ROW LEVEL SECURITY;
 ALTER TABLE tezroq.refund_holds NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.provider_transactions WHERE merchant_ref IS NOT NULL)
 OR EXISTS(SELECT FROM tezroq.refund_holds WHERE provider_hold) THEN
  RAISE EXCEPTION 'provider account or refund evidence exists; roll forward';
 END IF;
 ALTER TABLE tezroq.provider_transactions FORCE ROW LEVEL SECURITY;
 ALTER TABLE tezroq.refund_holds FORCE ROW LEVEL SECURITY;
 DROP TRIGGER audit_provider_refund ON tezroq.refund_holds;
 DROP TRIGGER protect_provider_refund_claim ON tezroq.refund_holds;
 DROP FUNCTION tezroq.protect_provider_refund_claim();
 REVOKE UPDATE(provider_dispatched_at) ON tezroq.refund_holds FROM tezroq_api;
 ALTER TABLE tezroq.refund_holds DROP COLUMN provider_dispatched_at,DROP COLUMN provider_hold;
 DROP INDEX tezroq.provider_account_transaction;
 ALTER TABLE tezroq.provider_transactions DROP COLUMN merchant_ref,DROP COLUMN service_ref,DROP COLUMN branch_ref;
END $$;
-- +goose StatementEnd
