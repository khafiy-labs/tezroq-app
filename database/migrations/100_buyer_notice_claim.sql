-- +goose Up
-- Claim the due event inside the materializer's transaction. A separate
-- identifier-only scan previously let all replicas contend for the same head.
-- A locked event must not stop processing a different ready event.
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.next_buyer_notice() RETURNS TABLE(org uuid,shop uuid,event_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT organization_id,store_id,id FROM tezroq.buyer_notice_events
 WHERE handled_at IS NULL AND next_attempt_at<=clock_timestamp()
 ORDER BY next_attempt_at,created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
$$;
-- +goose StatementEnd
-- +goose Down
-- No event is deleted or reset by this rollback.
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.next_buyer_notice() RETURNS TABLE(org uuid,shop uuid,event_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT organization_id,store_id,id FROM tezroq.buyer_notice_events
 WHERE handled_at IS NULL AND next_attempt_at<=clock_timestamp()
 ORDER BY next_attempt_at,created_at,id LIMIT 1
$$;
-- +goose StatementEnd
