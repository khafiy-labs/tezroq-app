-- +goose Up
-- The active expiry can be extended by a seller. orders.hold_expires_at
-- remains the original, immutable snapshot. Each extension is in order_history.
GRANT UPDATE(expires_at) ON tezroq.reservations TO tezroq_api;

-- The worker has no direct access to orders or payments. Lock the order first,
-- then check its current state and actual reservation deadline. Any cancellation
-- and history insert roll back with the worker's inventory settlement.
-- +goose StatementBegin
CREATE FUNCTION tezroq.expire_order_hold(org uuid, shop uuid, hold uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o tezroq.orders%ROWTYPE;
BEGIN
 IF org IS DISTINCT FROM nullif(current_setting('app.organization_id',true),'')::uuid
 OR shop IS DISTINCT FROM nullif(current_setting('app.store_id',true),'')::uuid THEN
  RETURN false;
 END IF;
 SELECT * INTO o FROM tezroq.orders WHERE organization_id=org AND store_id=shop AND reservation_id=hold FOR UPDATE;
 IF NOT EXISTS (SELECT FROM tezroq.reservations WHERE organization_id=org AND store_id=shop AND id=hold
  AND status='active' AND expires_at<=clock_timestamp() FOR UPDATE) THEN
  RETURN false;
 END IF;
 -- Standalone and legacy reservations retain their previous semantics.
 IF o.id IS NULL OR NOT coalesce(o.payment_snapshot ? 'deadlines',false) THEN RETURN true; END IF;
 IF o.status='cancelled' THEN RETURN true; END IF;
 IF o.status<>'pending' THEN RETURN false; END IF;
 -- A real receipt, pending evidence or uncertain provider operation protects
 -- stock irrespective of elapsed time. Do not interpret a rejected proof as
 -- absence of money. Transfer requirements are reconciled in the payment stage.
 IF EXISTS (SELECT FROM tezroq.payments WHERE organization_id=org AND store_id=shop AND order_id=o.id)
 OR EXISTS (SELECT FROM tezroq.payment_attempts WHERE organization_id=org AND store_id=shop AND order_id=o.id
  AND status IN ('open','pending_review','accepted','rejected'))
 OR EXISTS (SELECT FROM tezroq.provider_transactions p JOIN tezroq.payment_attempts a
  ON (a.organization_id,a.store_id,a.id)=(p.organization_id,p.store_id,p.attempt_id)
  WHERE a.organization_id=org AND a.store_id=shop AND a.order_id=o.id AND p.state IN ('prepared','paid')) THEN
  RETURN false;
 END IF;
 IF o.payment_method<>'cash' THEN RETURN false; END IF;
 UPDATE tezroq.orders SET status='cancelled',stock_review_at=NULL WHERE organization_id=org AND store_id=shop AND id=o.id;
 INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,previous_status,reason,address,location,assignee,internal_note)
 SELECT organization_id,store_id,order_id,version+1,o.actor_id,'cancelled','pending','system_cash_hold_expired',address,location,assignee,'System expiry'
 FROM tezroq.order_history WHERE organization_id=org AND store_id=shop AND order_id=o.id ORDER BY version DESC LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing order history'; END IF;
 RETURN true;
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.expire_order_hold(uuid,uuid,uuid) FROM PUBLIC,tezroq_api;
GRANT EXECUTE ON FUNCTION tezroq.expire_order_hold(uuid,uuid,uuid) TO tezroq_worker;

-- +goose Down
DROP FUNCTION tezroq.expire_order_hold(uuid,uuid,uuid);
REVOKE UPDATE(expires_at) ON tezroq.reservations FROM tezroq_api;
