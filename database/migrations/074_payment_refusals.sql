-- +goose Up
-- A refused money action rolls back, so the API records it in a second
-- transaction. The row has fixed codes only, never the text of the request.
-- +goose StatementBegin
CREATE FUNCTION tezroq.audit_refusal(operation text, reason text, target uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF (operation IN ('payment','receipt_review','refund_hold','refund_cancel','refund','expense','reversal')
  AND reason ~ '^[A-Z_]{1,64}$') IS NOT TRUE THEN
  RAISE EXCEPTION 'invalid payment refusal' USING ERRCODE='22023';
 END IF;
 INSERT INTO tezroq.audit_log(organization_id,store_id,actor_id,request_id,action,resource,resource_id,diff)
 VALUES(current_setting('app.organization_id')::uuid,current_setting('app.store_id')::uuid,current_setting('app.actor_id')::uuid,
  coalesce(nullif(current_setting('app.request_id',true),''),gen_random_uuid()::text),'INSERT','payment_refusal',target,
  jsonb_build_object('operation',operation,'reason',reason));
END $$;
-- +goose StatementEnd
COMMENT ON FUNCTION tezroq.audit_refusal IS 'Records a refused money action. target is the requested ID, which can be unknown in the store, or the store ID';
REVOKE ALL ON FUNCTION tezroq.audit_refusal FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.audit_refusal TO tezroq_api;

-- +goose Down
-- The recorded refusals stay in the audit log.
DROP FUNCTION tezroq.audit_refusal;
