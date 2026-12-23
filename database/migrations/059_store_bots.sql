-- +goose Up
-- One Telegram bot of a store. The API encrypts the token, so a copy of the
-- database alone gives no access to a bot.
CREATE TABLE tezroq.store_bots (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 bot_id bigint NOT NULL UNIQUE CHECK (bot_id>0),
 username text NOT NULL,
 token_cipher bytea NOT NULL,
 token_changed_at timestamptz NOT NULL DEFAULT now(),
 has_main_app boolean NOT NULL DEFAULT false,
 version bigint NOT NULL DEFAULT 1,
 name_uz text NOT NULL DEFAULT '',
 name_ru text NOT NULL DEFAULT '',
 short_uz text NOT NULL DEFAULT '',
 short_ru text NOT NULL DEFAULT '',
 description_uz text NOT NULL DEFAULT '',
 description_ru text NOT NULL DEFAULT '',
 welcome_uz text NOT NULL DEFAULT '',
 welcome_ru text NOT NULL DEFAULT '',
 menu_text text NOT NULL,
 photo_media uuid,
 pending text[] NOT NULL DEFAULT '{}',
 synced_at timestamptz,
 sync_error text NOT NULL DEFAULT '',
 retry_at timestamptz,
 PRIMARY KEY (organization_id,store_id),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.store_bots.id IS 'Identity of the row in the audit log';
COMMENT ON COLUMN tezroq.store_bots.token_cipher IS 'AES-256-GCM under BOT_TOKEN_KEY, bound to the store and the bot';
COMMENT ON COLUMN tezroq.store_bots.pending IS 'Items that Telegram does not have yet';
REVOKE ALL ON tezroq.store_bots FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE,DELETE ON tezroq.store_bots TO tezroq_api;
ALTER TABLE tezroq.store_bots ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.store_bots USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
-- A webhook, a Mini App login and the address of a bot know only the bot ID.
CREATE POLICY telegram_bot ON tezroq.store_bots FOR SELECT TO tezroq_api
 USING (bot_id=nullif(current_setting('app.telegram_bot',true),'')::bigint);
CREATE POLICY definer ON tezroq.store_bots FOR SELECT TO tezroq_migrate USING (true);
-- The audit log must never contain token_cipher.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON tezroq.store_bots
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('bot_id','username','token_changed_at',
 'name_uz','name_ru','short_uz','short_ru','description_uz','description_ru','welcome_uz','welcome_ru','menu_text','photo_media');

-- The organization of a store, for a platform admin only. NULL for an unknown store.
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_store_org(shop uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT tezroq.platform_actor() THEN RAISE insufficient_privilege; END IF;
 RETURN (SELECT organization_id FROM tezroq.stores WHERE id=shop);
END
$$;
-- +goose StatementEnd
-- The name of the store that has the bot, for a platform admin only.
-- +goose StatementBegin
CREATE FUNCTION tezroq.platform_bot_store(bot bigint, OUT shop uuid, OUT name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT tezroq.platform_actor() THEN RAISE insufficient_privilege; END IF;
 SELECT s.id,s.name INTO shop,name FROM tezroq.store_bots b
 JOIN tezroq.stores s ON (s.organization_id,s.id)=(b.organization_id,b.store_id) WHERE b.bot_id=bot;
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.platform_store_org,tezroq.platform_bot_store FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.platform_store_org,tezroq.platform_bot_store TO tezroq_api;

-- NULL means the shared bot. The owner of a store bot can sign data for any
-- Telegram user, so a session of a store bot is valid only in that store.
ALTER TABLE tezroq.sessions ADD COLUMN bot_id bigint;
COMMENT ON COLUMN tezroq.sessions.bot_id IS 'Store bot that signed the Mini App data. NULL for the shared bot';

-- +goose Down
-- The previous API accepts every buyer session in every store.
DELETE FROM tezroq.sessions WHERE bot_id IS NOT NULL;
ALTER TABLE tezroq.sessions DROP COLUMN bot_id;
DROP FUNCTION tezroq.platform_bot_store,tezroq.platform_store_org;
DROP TABLE tezroq.store_bots;
