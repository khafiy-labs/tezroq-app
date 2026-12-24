-- +goose Up
-- A Telegram account that opened a bot for one store. Telegram lets a bot
-- write only to such an account. tezroq.buyers gives its customer profile.
CREATE TABLE tezroq.buyer_chats (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 bot_id bigint NOT NULL CHECK (bot_id>0),
 telegram_id text NOT NULL CHECK (telegram_id ~ '^[1-9][0-9]{0,18}$'),
 linked_at timestamptz NOT NULL DEFAULT now(),
 blocked_at timestamptz,
 selected_at timestamptz,
 order_id uuid,
 PRIMARY KEY (bot_id,telegram_id,organization_id,store_id),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores,
 FOREIGN KEY (organization_id,store_id,order_id) REFERENCES tezroq.orders,
 CHECK (order_id IS NULL OR selected_at IS NOT NULL)
);
COMMENT ON COLUMN tezroq.buyer_chats.telegram_id IS 'Sender that Telegram named in the webhook. It is also the ID of the private chat';
COMMENT ON COLUMN tezroq.buyer_chats.blocked_at IS 'When Telegram reported that the buyer blocked the bot';
COMMENT ON COLUMN tezroq.buyer_chats.selected_at IS 'When the buyer selected this store in the bot. NULL while another store is selected';
COMMENT ON COLUMN tezroq.buyer_chats.order_id IS 'Order that the buyer selected. NULL for a general question';

-- One-time links from the Mini App to the bot. Only a digest is stored.
CREATE TABLE tezroq.chat_links (
 digest bytea PRIMARY KEY,
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 bot_id bigint NOT NULL,
 telegram_id text NOT NULL,
 order_id uuid,
 expires_at timestamptz NOT NULL,
 used_at timestamptz,
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores,
 FOREIGN KEY (organization_id,store_id,order_id) REFERENCES tezroq.orders
);
COMMENT ON COLUMN tezroq.chat_links.telegram_id IS 'Account of the Mini App session. Another account cannot use the link';

REVOKE ALL ON tezroq.buyer_chats,tezroq.chat_links FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.buyer_chats TO tezroq_api;
GRANT UPDATE(linked_at,blocked_at,selected_at,order_id) ON tezroq.buyer_chats TO tezroq_api;
GRANT SELECT,INSERT,DELETE ON tezroq.chat_links TO tezroq_api;
GRANT UPDATE(used_at) ON tezroq.chat_links TO tezroq_api;
ALTER TABLE tezroq.buyer_chats ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.chat_links ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.buyer_chats USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY tenant ON tezroq.chat_links USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
-- The webhook knows only the bot and the sender. The shared bot serves many stores.
CREATE POLICY telegram_sender ON tezroq.buyer_chats TO tezroq_api USING (
 bot_id=nullif(current_setting('app.telegram_bot',true),'')::bigint
 AND telegram_id=nullif(current_setting('app.telegram_sender',true),''));
CREATE POLICY telegram_sender ON tezroq.chat_links TO tezroq_api USING (
 bot_id=nullif(current_setting('app.telegram_bot',true),'')::bigint
 AND telegram_id=nullif(current_setting('app.telegram_sender',true),''));

-- +goose Down
DROP TABLE tezroq.chat_links,tezroq.buyer_chats;
