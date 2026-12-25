-- +goose Up
-- The API role cannot change a request. This function is the only change that an
-- owner can make. The answer is cancelled, missing or stale.
-- +goose StatementBegin
CREATE FUNCTION tezroq.cancel_plan_request(request uuid,expected bigint) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 org uuid := nullif(current_setting('app.organization_id',true),'')::uuid;
 shop uuid := nullif(current_setting('app.store_id',true),'')::uuid;
 actor uuid := nullif(current_setting('app.actor_id',true),'')::uuid;
 r record;
BEGIN
 -- Support access is not a membership, so it cannot cancel.
 PERFORM FROM tezroq.memberships WHERE organization_id=org AND store_id=shop AND user_id=actor
  AND role='owner' AND blocked_at IS NULL;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT version,closed_at INTO r FROM tezroq.plan_requests WHERE organization_id=org AND store_id=shop AND id=request FOR UPDATE;
 IF NOT FOUND THEN RETURN 'missing'; END IF;
 IF r.closed_at IS NOT NULL OR r.version<>expected THEN RETURN 'stale'; END IF;
 UPDATE tezroq.plan_requests SET status='cancelled',closed_at=clock_timestamp(),version=version+1
 WHERE organization_id=org AND store_id=shop AND id=request;
 RETURN 'cancelled';
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.cancel_plan_request FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.cancel_plan_request TO tezroq_api;

-- +goose Down
DROP FUNCTION tezroq.cancel_plan_request;
