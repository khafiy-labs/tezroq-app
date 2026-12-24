-- +goose Up
ALTER TABLE tezroq.payment_attempts ADD COLUMN review_due_at timestamptz, ADD COLUMN review_overdue_at timestamptz;
COMMENT ON COLUMN tezroq.payment_attempts.review_due_at IS 'Receipt review deadline fixed at first submission using the order payment-policy snapshot';
COMMENT ON COLUMN tezroq.payment_attempts.review_overdue_at IS 'Durable review queue escalation, not payment acceptance or stock release';
GRANT UPDATE(review_due_at) ON tezroq.payment_attempts TO tezroq_api;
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
  AND (status IN ('pending_review','accepted','rejected') OR status='open' AND o.payment_method<>'transfer'))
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
GRANT SELECT(organization_id,store_id,id,status,method,review_due_at,review_overdue_at), UPDATE(review_overdue_at) ON tezroq.payment_attempts TO tezroq_worker;
CREATE POLICY overdue_receipt_review ON tezroq.payment_attempts FOR SELECT TO tezroq_worker USING(
 status='pending_review' AND method='transfer' AND review_due_at<=statement_timestamp() AND review_overdue_at IS NULL);
-- +goose Down
DROP POLICY overdue_receipt_review ON tezroq.payment_attempts;
REVOKE SELECT(organization_id,store_id,id,status,method,review_due_at,review_overdue_at), UPDATE(review_overdue_at) ON tezroq.payment_attempts FROM tezroq_worker;
REVOKE UPDATE(review_due_at) ON tezroq.payment_attempts FROM tezroq_api;
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.payment_attempts IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.payment_attempts NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.payment_attempts WHERE review_due_at IS NOT NULL OR review_overdue_at IS NOT NULL) THEN
  RAISE EXCEPTION 'review deadline evidence exists; roll forward';
 END IF;
END $$;
-- +goose StatementEnd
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
ALTER TABLE tezroq.payment_attempts DROP COLUMN review_overdue_at, DROP COLUMN review_due_at;
ALTER TABLE tezroq.payment_attempts FORCE ROW LEVEL SECURITY;
