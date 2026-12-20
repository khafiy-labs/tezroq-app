-- +goose Up
-- The webhook sets app.telegram_bot and app.telegram_sender, so each
-- request sees only the link and receipts of its own bot and sender.
ALTER TABLE tezroq.telegram_sellers ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.telegram_updates ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY telegram_sender ON tezroq.telegram_sellers FOR SELECT
 USING (bot_id = nullif(current_setting('app.telegram_bot', true), '')::bigint
    AND sender_id = nullif(current_setting('app.telegram_sender', true), '')::bigint);
CREATE POLICY telegram_bot ON tezroq.telegram_updates
 USING (bot_id = nullif(current_setting('app.telegram_bot', true), '')::bigint)
 WITH CHECK (bot_id = nullif(current_setting('app.telegram_bot', true), '')::bigint);
-- +goose Down
DROP POLICY telegram_bot ON tezroq.telegram_updates;
DROP POLICY telegram_sender ON tezroq.telegram_sellers;
ALTER TABLE tezroq.telegram_updates NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.telegram_sellers NO FORCE ROW LEVEL SECURITY, DISABLE ROW LEVEL SECURITY;
