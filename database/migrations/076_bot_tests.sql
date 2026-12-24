-- +goose Up
-- Only the owner of a store connects a bot, because the holder of a bot token
-- can act for every buyer of the store.
INSERT INTO tezroq.permissions(code,description) VALUES ('store.bot_manage','Do‘kon botini ulash, uzish va sinash');
INSERT INTO tezroq.role_permissions(role,permission,scope) VALUES ('owner','store.bot_manage','store');

-- Tells whether another store has the bot. The caller must hold the token of
-- the bot. Only a platform admin gets the name of the other store.
-- +goose StatementBegin
CREATE FUNCTION tezroq.bot_holder(bot bigint, OUT connected boolean, OUT taken boolean, OUT name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 shop uuid := nullif(current_setting('app.store_id',true),'')::uuid;
 holder uuid;
BEGIN
 IF shop IS NULL THEN RAISE insufficient_privilege; END IF;
 SELECT s.id,s.name INTO holder,name FROM tezroq.store_bots b
 JOIN tezroq.stores s ON (s.organization_id,s.id)=(b.organization_id,b.store_id) WHERE b.bot_id=bot;
 connected := holder IS NOT NULL AND holder=shop;
 taken := holder IS NOT NULL AND holder<>shop;
 IF NOT taken OR NOT tezroq.platform_actor() THEN name := ''; END IF;
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.bot_holder FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.bot_holder TO tezroq_api;

-- The rows of a test belong to the connection. They go with it, so a new bot
-- needs a new test.
CREATE TABLE tezroq.bot_test_links (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 digest bytea NOT NULL,
 created_by uuid NOT NULL REFERENCES tezroq.users,
 expires_at timestamptz NOT NULL,
 PRIMARY KEY (organization_id,store_id),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.store_bots ON DELETE CASCADE
);
COMMENT ON COLUMN tezroq.bot_test_links.digest IS 'SHA-256 of the code. The code itself is only in the link';
CREATE TABLE tezroq.bot_testers (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 telegram_id text NOT NULL CHECK (telegram_id ~ '^[1-9][0-9]{0,18}$'),
 name text NOT NULL DEFAULT '',
 invited_by uuid NOT NULL REFERENCES tezroq.users,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 PRIMARY KEY (organization_id,store_id,telegram_id),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.store_bots ON DELETE CASCADE
);
COMMENT ON TABLE tezroq.bot_testers IS 'Telegram accounts whose checkout is a test. Their test changes no order, money or stock';
CREATE TABLE tezroq.bot_test_orders (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 telegram_id text NOT NULL,
 request_key text NOT NULL,
 total_minor bigint NOT NULL CHECK (total_minor>=0),
 currency text NOT NULL,
 delivery boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (organization_id,store_id,id),
 UNIQUE (organization_id,store_id,telegram_id,request_key),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.store_bots ON DELETE CASCADE
);
COMMENT ON TABLE tezroq.bot_test_orders IS 'Results of passed tests. Reports and work lists do not read this table';
REVOKE ALL ON tezroq.bot_test_links,tezroq.bot_testers,tezroq.bot_test_orders FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE,DELETE ON tezroq.bot_test_links,tezroq.bot_testers TO tezroq_api;
GRANT SELECT,INSERT ON tezroq.bot_test_orders TO tezroq_api;
ALTER TABLE tezroq.bot_test_links ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.bot_testers ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.bot_test_orders ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.bot_test_links USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY tenant ON tezroq.bot_testers USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY tenant ON tezroq.bot_test_orders USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON tezroq.bot_test_links
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('expires_at');

-- +goose Down
DROP TABLE tezroq.bot_test_orders,tezroq.bot_testers,tezroq.bot_test_links;
DROP FUNCTION tezroq.bot_holder;
DELETE FROM tezroq.role_permissions WHERE permission='store.bot_manage';
DELETE FROM tezroq.permissions WHERE code='store.bot_manage';
