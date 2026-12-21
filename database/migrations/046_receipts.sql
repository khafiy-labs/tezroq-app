-- +goose Up
-- Older receipts were recorded before notification and cannot prove success.
ALTER TABLE tezroq.inbox ADD COLUMN completed_at timestamptz;
GRANT UPDATE(completed_at) ON tezroq.inbox TO tezroq_worker;
CREATE INDEX receipt_expiry ON tezroq.inbox(completed_at,event_id) WHERE consumer='receipt';
CREATE POLICY receipt_cleanup ON tezroq.inbox TO tezroq_migrate USING (true);
CREATE POLICY delivery_cleanup ON tezroq.deliveries_log TO tezroq_migrate USING (true);
CREATE POLICY event_cleanup ON tezroq.outbox TO tezroq_migrate USING (true);
-- +goose StatementBegin
CREATE FUNCTION tezroq.cleanup_receipts() RETURNS void LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
 WITH expired AS MATERIALIZED (
   SELECT organization_id,store_id,event_id FROM tezroq.inbox
   WHERE consumer='receipt' AND completed_at < now()-interval '30 days'
   ORDER BY completed_at,event_id LIMIT 500 FOR UPDATE SKIP LOCKED
 ), deliveries AS (
   DELETE FROM tezroq.deliveries_log d USING expired e
   WHERE (d.organization_id,d.store_id,d.event_id)=(e.organization_id,e.store_id,e.event_id)
 ), receipts AS (
   DELETE FROM tezroq.inbox i USING expired e WHERE i.consumer='receipt' AND i.event_id=e.event_id
 )
 DELETE FROM tezroq.outbox o USING expired e WHERE o.id=e.event_id;
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.cleanup_receipts() FROM PUBLIC,tezroq_api;
GRANT EXECUTE ON FUNCTION tezroq.cleanup_receipts() TO tezroq_worker;
-- +goose Down
DROP FUNCTION tezroq.cleanup_receipts();
DROP POLICY event_cleanup ON tezroq.outbox;
DROP POLICY delivery_cleanup ON tezroq.deliveries_log;
DROP POLICY receipt_cleanup ON tezroq.inbox;
ALTER TABLE tezroq.inbox DROP COLUMN completed_at;
