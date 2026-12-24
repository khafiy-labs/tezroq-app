-- +goose Up
ALTER TABLE tezroq.receipt_reviews ADD COLUMN no_money_confirmed boolean NOT NULL DEFAULT false;
ALTER TABLE tezroq.receipt_reviews ADD CONSTRAINT review_no_money_only_rejected CHECK(NOT no_money_confirmed OR decision='rejected') NOT VALID;
ALTER TABLE tezroq.receipt_reviews VALIDATE CONSTRAINT review_no_money_only_rejected;
CREATE TABLE tezroq.transfer_retry_grants (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, order_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(), attempt_id uuid NOT NULL, actor_id uuid NOT NULL REFERENCES tezroq.users,
 automatic boolean NOT NULL, auto_slot boolean GENERATED ALWAYS AS(CASE WHEN automatic THEN true END) STORED,
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 granted_at timestamptz NOT NULL DEFAULT clock_timestamp(), previous_deadline timestamptz NOT NULL,
 deadline timestamptz NOT NULL CHECK(deadline>=previous_deadline),
 PRIMARY KEY(organization_id,store_id,id),
 UNIQUE(organization_id,store_id,order_id,auto_slot),
 FOREIGN KEY(organization_id,store_id,order_id) REFERENCES tezroq.orders,
 FOREIGN KEY(organization_id,store_id,attempt_id) REFERENCES tezroq.receipt_reviews
);
COMMENT ON TABLE tezroq.transfer_retry_grants IS 'Immutable no-money confirmation and retry grants, automatic at most one per order';
REVOKE ALL ON tezroq.transfer_retry_grants FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.transfer_retry_grants TO tezroq_api;
ALTER TABLE tezroq.transfer_retry_grants ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.transfer_retry_grants USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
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
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.transfer_retry_grants,tezroq.receipt_reviews IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.transfer_retry_grants NO FORCE ROW LEVEL SECURITY;
 ALTER TABLE tezroq.receipt_reviews NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.transfer_retry_grants) OR EXISTS(SELECT FROM tezroq.receipt_reviews WHERE no_money_confirmed) THEN
  RAISE EXCEPTION 'retry evidence exists; roll forward';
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
DROP TABLE tezroq.transfer_retry_grants;
ALTER TABLE tezroq.receipt_reviews DROP COLUMN no_money_confirmed;
ALTER TABLE tezroq.receipt_reviews FORCE ROW LEVEL SECURITY;
