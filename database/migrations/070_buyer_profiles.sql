-- +goose Up
-- A buyer has one profile per store. Before, all stores of an organization
-- shared it, so a phone or an address of one store could reach another one.
ALTER TABLE tezroq.buyers NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.orders NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.order_history NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.customers NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.customer_channels NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.customer_orders NO FORCE ROW LEVEL SECURITY;

-- The store of the first order gave the data of the profile, so it keeps the
-- profile. Every other store gets a new one from its own first order.
CREATE TEMP TABLE visits ON COMMIT DROP AS
 SELECT b.organization_id,v.store_id,b.telegram_id,b.user_id,b.customer_id AS old_id,v.contact,v.created_at,
 row_number() OVER w=1 AS keeps,CASE WHEN row_number() OVER w=1 THEN b.customer_id ELSE gen_random_uuid() END AS customer_id
 FROM tezroq.buyers b JOIN (
 SELECT DISTINCT ON (o.organization_id,o.store_id,o.actor_id) o.organization_id,o.store_id,o.actor_id,o.contact,h.created_at
 FROM tezroq.orders o JOIN tezroq.order_history h
 ON (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) AND h.version=1
 ORDER BY o.organization_id,o.store_id,o.actor_id,h.created_at,o.id
 ) v ON (v.organization_id,v.actor_id)=(b.organization_id,b.user_id)
 WINDOW w AS (PARTITION BY b.organization_id,b.user_id ORDER BY v.created_at,v.store_id);
INSERT INTO tezroq.customers(organization_id,id,display_name,source,created_at)
 SELECT organization_id,customer_id,contact,'telegram',created_at FROM visits WHERE NOT keeps;
INSERT INTO tezroq.customer_channels(organization_id,customer_id,kind,value)
 SELECT organization_id,customer_id,'contact',contact FROM visits WHERE NOT keeps;
UPDATE tezroq.customer_orders h SET customer_id=v.customer_id FROM visits v,tezroq.orders o
 WHERE NOT v.keeps AND (h.organization_id,h.store_id,h.customer_id)=(v.organization_id,v.store_id,v.old_id)
 AND (o.organization_id,o.store_id,o.id,o.actor_id)=(h.organization_id,h.store_id,h.order_id,v.user_id);

DROP TABLE tezroq.buyers;
CREATE TABLE tezroq.buyers (
 organization_id uuid NOT NULL,
 -- The previous API does not send the store, but its tenant context names it.
 store_id uuid NOT NULL DEFAULT nullif(current_setting('app.store_id',true),'')::uuid,
 telegram_id text NOT NULL CHECK(telegram_id ~ '^[1-9][0-9]{0,18}$'),
 user_id uuid NOT NULL REFERENCES tezroq.users,
 customer_id uuid NOT NULL,
 username text NOT NULL DEFAULT '' CHECK(username ~ '^[A-Za-z0-9_]{0,32}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,store_id,telegram_id),
 UNIQUE(organization_id,store_id,user_id),
 UNIQUE(organization_id,customer_id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 FOREIGN KEY(organization_id,customer_id) REFERENCES tezroq.customers
);
COMMENT ON TABLE tezroq.buyers IS 'Verified Telegram account of one store and its purchaser profile';
COMMENT ON COLUMN tezroq.buyers.telegram_id IS 'User ID from signed Mini App data, never from a request body';
COMMENT ON COLUMN tezroq.buyers.user_id IS 'Actor of the buyer orders. It has no membership and cannot log in';
COMMENT ON COLUMN tezroq.buyers.username IS 'Telegram username at the last order. It can change, so it never identifies the buyer';
INSERT INTO tezroq.buyers(organization_id,store_id,telegram_id,user_id,customer_id,created_at)
 SELECT organization_id,store_id,telegram_id,user_id,customer_id,created_at FROM visits;
REVOKE ALL ON tezroq.buyers FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE(username) ON tezroq.buyers TO tezroq_api;
ALTER TABLE tezroq.buyers ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.buyers USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);

ALTER TABLE tezroq.orders FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.order_history FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.customers FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.customer_channels FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.customer_orders FORCE ROW LEVEL SECURITY;

-- What the buyer saved for the next order. The consent 'checkout_profile'
-- records the decision, separately from 'marketing'.
ALTER TABLE tezroq.customer_channels ADD COLUMN verified_at timestamptz;
COMMENT ON COLUMN tezroq.customer_channels.verified_at IS 'When Telegram confirmed that the phone belongs to the buyer. NULL for a typed phone';
ALTER TABLE tezroq.addresses ADD COLUMN zone text NOT NULL DEFAULT '', ADD COLUMN used_at timestamptz NOT NULL DEFAULT now();
COMMENT ON COLUMN tezroq.addresses.zone IS 'Delivery zone of the store. Empty when the store has no zones';
CREATE TABLE tezroq.recipients (
 organization_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 name text NOT NULL CHECK(btrim(name)<>''),
 phone text NOT NULL CHECK(phone ~ '^[+][1-9][0-9]{7,14}$'),
 address text NOT NULL DEFAULT '',
 zone text NOT NULL DEFAULT '',
 used_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,customer_id,id),
 UNIQUE(organization_id,customer_id,name,phone),
 FOREIGN KEY(organization_id,customer_id) REFERENCES tezroq.customers
);
COMMENT ON TABLE tezroq.recipients IS 'Other people who receive orders of the buyer. Only the buyer reads them';
REVOKE ALL ON tezroq.recipients FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,DELETE,UPDATE(address,zone,used_at) ON tezroq.recipients TO tezroq_api;
ALTER TABLE tezroq.recipients ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.recipients USING (organization_id=nullif(current_setting('app.organization_id',true),'')::uuid);
GRANT UPDATE(display_name) ON tezroq.customers TO tezroq_api;
GRANT DELETE,UPDATE(verified_at) ON tezroq.customer_channels TO tezroq_api;
GRANT DELETE,UPDATE(used_at) ON tezroq.addresses TO tezroq_api;

-- A phone that the buyer shares with the bot during checkout. The bot does not
-- tell the store, so the Mini App asks for the contact first.
CREATE TABLE tezroq.contact_requests (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 bot_id bigint NOT NULL CHECK(bot_id>0),
 telegram_id text NOT NULL CHECK(telegram_id ~ '^[1-9][0-9]{0,18}$'),
 phone text CHECK(phone ~ '^[+][1-9][0-9]{7,14}$'),
 expires_at timestamptz NOT NULL,
 PRIMARY KEY(bot_id,telegram_id,organization_id,store_id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.contact_requests.phone IS 'Own phone of the account from the webhook. NULL until Telegram sends it';
REVOKE ALL ON tezroq.contact_requests FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,DELETE,UPDATE(phone,expires_at) ON tezroq.contact_requests TO tezroq_api;
ALTER TABLE tezroq.contact_requests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.contact_requests USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY telegram_sender ON tezroq.contact_requests TO tezroq_api USING (
 bot_id=nullif(current_setting('app.telegram_bot',true),'')::bigint
 AND telegram_id=nullif(current_setting('app.telegram_sender',true),''));
CREATE POLICY cleanup ON tezroq.contact_requests TO tezroq_migrate USING (expires_at<=now());

ALTER TABLE tezroq.sessions ADD COLUMN telegram_name text NOT NULL DEFAULT '', ADD COLUMN telegram_username text NOT NULL DEFAULT '';
COMMENT ON COLUMN tezroq.sessions.telegram_name IS 'Display name from signed Mini App data. A suggestion for the checkout, not a verified name';

-- The log says that the saved data changed and never contains the data.
-- +goose StatementBegin
CREATE FUNCTION tezroq.record_profile_change(customer uuid, saved boolean) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO tezroq.audit_log(organization_id,store_id,actor_id,request_id,action,resource,resource_id,diff)
 SELECT b.organization_id,b.store_id,coalesce(nullif(current_setting('app.actor_id',true),'')::uuid,b.user_id),
 coalesce(nullif(current_setting('app.request_id',true),''),gen_random_uuid()::text),
 CASE WHEN saved THEN 'UPDATE' ELSE 'DELETE' END,'checkout_profile',b.customer_id,'{}'
 FROM tezroq.buyers b WHERE b.organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND b.store_id=nullif(current_setting('app.store_id',true),'')::uuid AND b.customer_id=customer
$$;
CREATE OR REPLACE FUNCTION tezroq.cleanup_login() RETURNS void LANGUAGE sql SECURITY DEFINER
 SET search_path=pg_catalog,pg_temp AS $$
 UPDATE tezroq.sessions SET telegram_proof=NULL WHERE telegram_proof IS NOT NULL AND created_at<=now()-interval '5 minutes';
 DELETE FROM tezroq.sessions WHERE expires_at<=now() AND telegram_proof IS NULL;
 DELETE FROM tezroq.login_links WHERE expires_at<=now();
 DELETE FROM tezroq.telegram_updates WHERE received_at<=now()-interval '24 hours';
 DELETE FROM tezroq.contact_requests WHERE expires_at<=now();
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.record_profile_change FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.record_profile_change TO tezroq_api;

-- +goose Down
-- Keep this schema for an application rollback. Never discard customer data
-- or merge store-scoped identities while persisted records exist.
LOCK TABLE tezroq.buyers,tezroq.recipients,tezroq.contact_requests IN ACCESS EXCLUSIVE MODE;
ALTER TABLE tezroq.buyers NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.recipients NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.contact_requests NO FORCE ROW LEVEL SECURITY;
-- +goose StatementBegin
DO $$
BEGIN
 IF EXISTS(SELECT FROM tezroq.buyers) OR EXISTS(SELECT FROM tezroq.recipients) OR EXISTS(SELECT FROM tezroq.contact_requests) THEN
  RAISE EXCEPTION 'refusing to roll back populated buyer profiles';
 END IF;
END $$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.cleanup_login() RETURNS void LANGUAGE sql SECURITY DEFINER
 SET search_path=pg_catalog,pg_temp AS $$
 UPDATE tezroq.sessions SET telegram_proof=NULL WHERE telegram_proof IS NOT NULL AND created_at<=now()-interval '5 minutes';
 DELETE FROM tezroq.sessions WHERE expires_at<=now() AND telegram_proof IS NULL;
 DELETE FROM tezroq.login_links WHERE expires_at<=now();
 DELETE FROM tezroq.telegram_updates WHERE received_at<=now()-interval '24 hours';
$$;
-- +goose StatementEnd
DROP FUNCTION tezroq.record_profile_change;
ALTER TABLE tezroq.sessions DROP COLUMN telegram_name, DROP COLUMN telegram_username;
DROP TABLE tezroq.contact_requests,tezroq.recipients;
REVOKE UPDATE(display_name) ON tezroq.customers FROM tezroq_api;
REVOKE DELETE,UPDATE(verified_at) ON tezroq.customer_channels FROM tezroq_api;
REVOKE DELETE,UPDATE(used_at) ON tezroq.addresses FROM tezroq_api;
ALTER TABLE tezroq.customer_channels DROP COLUMN verified_at;
ALTER TABLE tezroq.addresses DROP COLUMN zone, DROP COLUMN used_at;
ALTER TABLE tezroq.buyers NO FORCE ROW LEVEL SECURITY;
CREATE TEMP TABLE visits ON COMMIT DROP AS
 SELECT DISTINCT ON (organization_id,telegram_id) organization_id,telegram_id,user_id,customer_id,created_at
 FROM tezroq.buyers ORDER BY organization_id,telegram_id,created_at,store_id;
DROP TABLE tezroq.buyers;
CREATE TABLE tezroq.buyers (
 organization_id uuid NOT NULL,
 telegram_id text NOT NULL CHECK(telegram_id ~ '^[1-9][0-9]{0,18}$'),
 user_id uuid NOT NULL UNIQUE REFERENCES tezroq.users,
 customer_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,telegram_id),
 FOREIGN KEY(organization_id,customer_id) REFERENCES tezroq.customers
);
INSERT INTO tezroq.buyers SELECT organization_id,telegram_id,user_id,customer_id,created_at FROM visits;
REVOKE ALL ON tezroq.buyers FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.buyers TO tezroq_api;
ALTER TABLE tezroq.buyers ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.buyers USING (organization_id=nullif(current_setting('app.organization_id',true),'')::uuid);
