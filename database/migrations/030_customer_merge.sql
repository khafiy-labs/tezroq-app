-- +goose Up
-- Only consolidate history in the authorized store. Profiles and consent
-- evidence may still be in use elsewhere in the organization.
-- +goose StatementBegin
CREATE FUNCTION tezroq.merge_customer_history(actor uuid, request_key text, src uuid, dst uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
 org uuid := current_setting('app.organization_id')::uuid;
 shop uuid := current_setting('app.store_id')::uuid;
 moved bigint;
BEGIN
 IF NOT EXISTS (SELECT FROM tezroq.memberships WHERE organization_id=org AND store_id=shop
                AND user_id=actor AND blocked_at IS NULL AND role='owner' FOR SHARE) THEN
   RAISE insufficient_privilege;
 END IF;
 IF src IS NULL OR dst IS NULL OR src=dst OR nullif(btrim(request_key),'') IS NULL THEN
   RAISE invalid_parameter_value;
 END IF;
 UPDATE tezroq.customer_orders SET customer_id=dst
 WHERE organization_id=org AND store_id=shop AND customer_id=src;
 GET DIAGNOSTICS moved = ROW_COUNT;
 IF moved>0 THEN
   INSERT INTO tezroq.audit_log(organization_id,store_id,actor_id,request_id,action,resource,resource_id,diff)
   VALUES(org,shop,actor,request_key,'UPDATE','customer_orders',dst,
          jsonb_build_object('before',src,'after',dst,'orders',moved));
 END IF;
 RETURN moved;
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.merge_customer_history FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.merge_customer_history TO tezroq_api;

-- +goose Down
DROP FUNCTION tezroq.merge_customer_history;
