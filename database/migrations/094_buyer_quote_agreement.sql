-- +goose NO TRANSACTION
-- +goose Up
-- An inquiry's Telegram identity and each offered agreement are immutable.
-- Legacy quotes have no linked buyer and cannot be accepted by a seller HTTP request.
ALTER TABLE tezroq.quotes ADD COLUMN inquiry_id uuid, ADD COLUMN buyer_telegram text;
ALTER TABLE tezroq.quotes ADD CONSTRAINT quote_buyer_source CHECK ((inquiry_id IS NULL AND buyer_telegram IS NULL) OR (inquiry_id IS NOT NULL AND buyer_telegram IS NOT NULL AND buyer_telegram ~ '^[1-9][0-9]{0,18}$')) NOT VALID;
ALTER TABLE tezroq.quotes VALIDATE CONSTRAINT quote_buyer_source;
CREATE UNIQUE INDEX CONCURRENTLY quote_inquiry_once ON tezroq.quotes(organization_id,store_id,inquiry_id) WHERE inquiry_id IS NOT NULL;
ALTER TABLE tezroq.quote_versions ADD COLUMN agreement jsonb;
ALTER TABLE tezroq.quote_versions ADD CONSTRAINT quote_agreement_object CHECK (agreement IS NULL OR jsonb_typeof(agreement)='object') NOT VALID;
ALTER TABLE tezroq.quote_versions VALIDATE CONSTRAINT quote_agreement_object;
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.quotes,tezroq.quote_versions IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.quotes NO FORCE ROW LEVEL SECURITY;
 ALTER TABLE tezroq.quote_versions NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.quotes WHERE inquiry_id IS NOT NULL) OR EXISTS(SELECT FROM tezroq.quote_versions WHERE agreement IS NOT NULL) THEN RAISE EXCEPTION 'preserve buyer quote agreements; roll forward'; END IF;
 ALTER TABLE tezroq.quote_versions DROP CONSTRAINT quote_agreement_object,DROP COLUMN agreement;
 DROP INDEX tezroq.quote_inquiry_once;
 ALTER TABLE tezroq.quotes DROP CONSTRAINT quote_buyer_source,DROP COLUMN buyer_telegram,DROP COLUMN inquiry_id;
 ALTER TABLE tezroq.quotes FORCE ROW LEVEL SECURITY;
 ALTER TABLE tezroq.quote_versions FORCE ROW LEVEL SECURITY;
END $$;
-- +goose StatementEnd
