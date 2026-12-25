-- name: GetBotHolder :one
SELECT h.connected::bool AS connected,h.taken::bool AS taken,h.name::text AS name FROM tezroq.bot_holder(@bot_id::bigint) h;

-- name: MarkBotRevoked :exec
UPDATE tezroq.store_bots SET sync_error='BOT_TOKEN_REVOKED',retry_at=NULL
WHERE organization_id= @organization_id AND store_id= @store_id AND bot_id= @bot_id AND sync_error<>'BOT_TOKEN_REVOKED';

-- name: SaveBotTestLink :one
INSERT INTO tezroq.bot_test_links(organization_id,store_id,digest,created_by,expires_at)
VALUES (@organization_id,@store_id,@digest,@created_by,now()+interval '10 minutes')
ON CONFLICT (organization_id,store_id) DO UPDATE SET digest= @digest,created_by= @created_by,expires_at=now()+interval '10 minutes'
RETURNING expires_at;

-- name: UseBotTestLink :one
DELETE FROM tezroq.bot_test_links
WHERE organization_id= @organization_id AND store_id= @store_id AND digest= @digest AND expires_at>now() RETURNING created_by;

-- name: SaveBotTester :exec
INSERT INTO tezroq.bot_testers(organization_id,store_id,telegram_id,name,invited_by,expires_at)
VALUES (@organization_id,@store_id,@telegram_id,@name,@invited_by,now()+interval '1 day')
ON CONFLICT (organization_id,store_id,telegram_id) DO UPDATE SET name= @name,invited_by= @invited_by,expires_at=now()+interval '1 day';

-- name: IsBotTester :one
SELECT EXISTS (SELECT FROM tezroq.bot_testers
WHERE organization_id= @organization_id AND store_id= @store_id AND telegram_id= @telegram_id AND expires_at>now());

-- name: ListBotTesters :many
SELECT name,expires_at FROM tezroq.bot_testers
WHERE organization_id= @organization_id AND store_id= @store_id AND expires_at>now() ORDER BY created_at LIMIT 20;

-- name: DeleteBotTesters :exec
DELETE FROM tezroq.bot_testers WHERE organization_id= @organization_id AND store_id= @store_id;

-- name: DeleteBotTestLink :exec
DELETE FROM tezroq.bot_test_links WHERE organization_id= @organization_id AND store_id= @store_id;

-- name: SaveBotTestOrder :exec
INSERT INTO tezroq.bot_test_orders(organization_id,store_id,telegram_id,request_key,total_minor,currency,delivery)
VALUES (@organization_id,@store_id,@telegram_id,@request_key,@total_minor,@currency,@delivery) ON CONFLICT DO NOTHING;

-- name: ListBotTestOrders :many
SELECT id::text AS id,status,total_minor::text AS total_minor,currency,delivery,created_at FROM tezroq.bot_test_orders
WHERE organization_id= @organization_id AND store_id= @store_id ORDER BY created_at DESC,id LIMIT 5;

-- name: AdvanceBotTestOrder :execrows
UPDATE tezroq.bot_test_orders SET status= @next_status
WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id AND status= @expected_status;

-- name: BotTestOrderStatus :one
SELECT status FROM tezroq.bot_test_orders WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id;
