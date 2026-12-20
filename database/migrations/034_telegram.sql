-- +goose Up
-- Provision only after verifying ownership of both accounts. One active store per bot and sender.
CREATE TABLE tezroq.telegram_sellers (
 bot_id bigint NOT NULL, sender_id bigint NOT NULL,
 organization_id uuid NOT NULL, store_id uuid NOT NULL, user_id uuid NOT NULL,
 PRIMARY KEY(bot_id,sender_id),
 FOREIGN KEY(organization_id,store_id,user_id) REFERENCES tezroq.memberships ON DELETE CASCADE
);
CREATE TABLE tezroq.telegram_updates (
 bot_id bigint NOT NULL, update_id bigint NOT NULL,
 PRIMARY KEY(bot_id,update_id)
);
REVOKE ALL ON tezroq.telegram_sellers,tezroq.telegram_updates FROM tezroq_api,tezroq_worker;
GRANT SELECT ON tezroq.telegram_sellers TO tezroq_api;
GRANT SELECT,INSERT ON tezroq.telegram_updates TO tezroq_api;
-- +goose Down
DROP TABLE tezroq.telegram_updates,tezroq.telegram_sellers;
