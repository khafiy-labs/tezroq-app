-- +goose Up
-- How a store takes money for its orders. A store without a row for a method
-- uses the default: cash is on, transfer and CLICK are off.
CREATE TABLE tezroq.payment_methods (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 method text NOT NULL CHECK (method IN ('cash','transfer','click')),
 version bigint NOT NULL DEFAULT 1 CHECK (version>0),
 enabled boolean NOT NULL DEFAULT false,
 instruction text NOT NULL DEFAULT '' CHECK (length(instruction)<=500),
 kind text NOT NULL DEFAULT '',
 holder text NOT NULL DEFAULT '',
 account text NOT NULL DEFAULT '',
 account_last4 text NOT NULL GENERATED ALWAYS AS (right(account,4)) STORED,
 bank text NOT NULL DEFAULT '',
 bank_code text NOT NULL DEFAULT '',
 confirmed_at timestamptz,
 confirmed_by uuid REFERENCES tezroq.users,
 merchant_ref text NOT NULL DEFAULT '' CHECK (merchant_ref ~ '^[0-9]{0,20}$'),
 service_ref text NOT NULL DEFAULT '' CHECK (service_ref ~ '^[0-9]{0,20}$'),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (organization_id,store_id,method),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores,
 CONSTRAINT payment_method_details CHECK (
  (kind='' AND holder='' AND account='' AND bank='' AND bank_code='') OR
  (method='transfer' AND holder<>'' AND (
   (kind='card' AND account ~ '^[0-9]{16}$' AND bank_code='') OR
   (kind='bank' AND account ~ '^[0-9]{20}$' AND bank<>'' AND bank_code ~ '^[0-9]{5}$')))),
 CONSTRAINT payment_method_confirmed CHECK ((confirmed_at IS NULL)=(confirmed_by IS NULL) AND (confirmed_at IS NULL OR kind<>'')),
 CONSTRAINT payment_method_usable CHECK (NOT enabled OR method='cash' OR (method='transfer' AND confirmed_at IS NOT NULL)),
 CONSTRAINT payment_method_provider CHECK (method='click' OR (merchant_ref='' AND service_ref=''))
);
COMMENT ON COLUMN tezroq.payment_methods.id IS 'Identity of the row in the audit log';
COMMENT ON COLUMN tezroq.payment_methods.account IS 'Card or bank account of the seller. Only the buyer of an unpaid transfer order reads it in full';
COMMENT ON COLUMN tezroq.payment_methods.confirmed_at IS 'When a member confirmed that these details belong to the store. A change of the details clears it';
COMMENT ON COLUMN tezroq.payment_methods.merchant_ref IS 'CLICK test merchant. Secrets never belong in this table';
REVOKE ALL ON tezroq.payment_methods FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE ON tezroq.payment_methods TO tezroq_api;
ALTER TABLE tezroq.payment_methods ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.payment_methods USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
-- The audit log must never contain account.
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.payment_methods
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('method','version','enabled','instruction','kind','holder',
 'account_last4','bank','bank_code','confirmed_at','merchant_ref','service_ref');

-- One try of a buyer to pay an order. It is not a receipt: only a row in
-- tezroq.payments means that the store has the money.
CREATE TABLE tezroq.payment_attempts (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 order_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES tezroq.users,
 request_key text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 128),
 method text NOT NULL CHECK (method IN ('transfer','click')),
 currency text NOT NULL CHECK (currency<>''),
 amount_minor bigint NOT NULL CHECK (amount_minor>0),
 status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending_review','accepted','rejected','cancelled')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (organization_id,store_id,id),
 UNIQUE (organization_id,store_id,actor_id,request_key),
 FOREIGN KEY (organization_id,store_id,order_id) REFERENCES tezroq.orders
);
REVOKE ALL ON tezroq.payment_attempts FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE(status) ON tezroq.payment_attempts TO tezroq_api;
ALTER TABLE tezroq.payment_attempts ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.payment_attempts USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);

INSERT INTO tezroq.permissions(code,description) VALUES ('finance.settings','To‘lov usullari va rekvizitlarni boshqarish');
INSERT INTO tezroq.role_permissions(role,permission,scope) VALUES
 ('owner','finance.settings','store'),('finance','finance.settings','store');

-- +goose Down
DELETE FROM tezroq.role_permissions WHERE permission='finance.settings';
DELETE FROM tezroq.permissions WHERE code='finance.settings';
DROP TABLE tezroq.payment_attempts,tezroq.payment_methods;
