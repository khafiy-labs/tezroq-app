-- +goose Up
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.expire_order_hold(org uuid, shop uuid, hold uuid) RETURNS boolean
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
  AND (status IN ('pending_review','accepted') OR status='open' AND o.payment_method<>'transfer'
    OR status='rejected' AND (o.payment_method<>'transfer' OR NOT EXISTS(
     SELECT FROM tezroq.receipt_reviews rv WHERE (rv.organization_id,rv.store_id,rv.attempt_id)=(payment_attempts.organization_id,payment_attempts.store_id,payment_attempts.id)
     AND (rv.no_money_confirmed OR EXISTS(SELECT FROM tezroq.transfer_retry_grants g
      WHERE (g.organization_id,g.store_id,g.attempt_id)=(rv.organization_id,rv.store_id,rv.attempt_id)))
    ))))
 OR EXISTS (SELECT FROM tezroq.provider_transactions p JOIN tezroq.payment_attempts a
  ON (a.organization_id,a.store_id,a.id)=(p.organization_id,p.store_id,p.attempt_id)
  WHERE a.organization_id=org AND a.store_id=shop AND a.order_id=o.id AND p.state IN ('prepared','paid')) THEN
  RETURN false;
 END IF;
 -- Individual CLICK orders with no provider attempt/evidence have the same
 -- independent deadline. Existing uncertain CLICK operations remain protected.
 IF o.payment_method NOT IN ('cash','transfer') AND NOT (o.source='quote' AND o.payment_method='click') THEN RETURN false; END IF;
 IF o.payment_method='transfer' THEN
  -- A local unpaid transfer attempt is not evidence or an external charge.
  UPDATE tezroq.payment_attempts SET status='cancelled' WHERE organization_id=org AND store_id=shop AND order_id=o.id AND method='transfer' AND status='open';
 END IF;
 UPDATE tezroq.orders SET status='cancelled',stock_review_at=NULL WHERE organization_id=org AND store_id=shop AND id=o.id;
 INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,previous_status,reason,address,location,assignee,internal_note)
 SELECT organization_id,store_id,order_id,version+1,o.actor_id,'cancelled','pending',CASE WHEN o.source='quote' THEN 'system_individual_hold_expired' WHEN o.payment_method='transfer' THEN 'system_transfer_hold_expired' ELSE 'system_cash_hold_expired' END,address,location,assignee,'System expiry'
 FROM tezroq.order_history WHERE organization_id=org AND store_id=shop AND order_id=o.id ORDER BY version DESC LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing order history'; END IF;
 RETURN true;
END $$;
-- +goose StatementEnd
-- +goose Down
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.expire_order_hold(org uuid, shop uuid, hold uuid) RETURNS boolean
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
  AND (status IN ('pending_review','accepted') OR status='open' AND o.payment_method<>'transfer'
    OR status='rejected' AND (o.payment_method<>'transfer' OR NOT EXISTS(
     SELECT FROM tezroq.receipt_reviews rv WHERE (rv.organization_id,rv.store_id,rv.attempt_id)=(payment_attempts.organization_id,payment_attempts.store_id,payment_attempts.id)
     AND (rv.no_money_confirmed OR EXISTS(SELECT FROM tezroq.transfer_retry_grants g
      WHERE (g.organization_id,g.store_id,g.attempt_id)=(rv.organization_id,rv.store_id,rv.attempt_id)))
    ))))
 OR EXISTS (SELECT FROM tezroq.provider_transactions p JOIN tezroq.payment_attempts a
  ON (a.organization_id,a.store_id,a.id)=(p.organization_id,p.store_id,p.attempt_id)
  WHERE a.organization_id=org AND a.store_id=shop AND a.order_id=o.id AND p.state IN ('prepared','paid')) THEN
  RETURN false;
 END IF;
 IF o.payment_method NOT IN ('cash','transfer') THEN RETURN false; END IF;
 IF o.payment_method='transfer' THEN
  -- A local unpaid transfer attempt is not evidence or an external charge.
  UPDATE tezroq.payment_attempts SET status='cancelled' WHERE organization_id=org AND store_id=shop AND order_id=o.id AND method='transfer' AND status='open';
 END IF;
 UPDATE tezroq.orders SET status='cancelled',stock_review_at=NULL WHERE organization_id=org AND store_id=shop AND id=o.id;
 INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,previous_status,reason,address,location,assignee,internal_note)
 SELECT organization_id,store_id,order_id,version+1,o.actor_id,'cancelled','pending',CASE WHEN o.payment_method='transfer' THEN 'system_transfer_hold_expired' ELSE 'system_cash_hold_expired' END,address,location,assignee,'System expiry'
 FROM tezroq.order_history WHERE organization_id=org AND store_id=shop AND order_id=o.id ORDER BY version DESC LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing order history'; END IF;
 RETURN true;
END $$;
-- +goose StatementEnd
