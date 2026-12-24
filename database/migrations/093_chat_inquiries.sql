-- +goose NO TRANSACTION
-- +goose Up
-- A Mini App question is an inbound message, not a Telegram webhook or sale.
ALTER TABLE tezroq.chat_messages ADD COLUMN inquiry_key text,
 ADD COLUMN inquiry_hash bytea, ADD COLUMN inquiry_cart jsonb;
ALTER TABLE tezroq.chat_messages DROP CONSTRAINT chat_messages_check,
 ADD CONSTRAINT chat_messages_direction_evidence CHECK (
 CASE direction WHEN 'in' THEN status='received' AND actor_id IS NULL AND client_key IS NULL AND
  ((update_id IS NOT NULL AND inquiry_key IS NULL AND inquiry_hash IS NULL AND inquiry_cart IS NULL)
   OR (update_id IS NULL AND inquiry_key IS NOT NULL AND inquiry_hash IS NOT NULL AND inquiry_cart IS NOT NULL))
 ELSE status<>'received' AND update_id IS NULL AND actor_id IS NOT NULL AND client_key IS NOT NULL AND length(request_hash)=32
  AND inquiry_key IS NULL AND inquiry_hash IS NULL AND inquiry_cart IS NULL END) NOT VALID,
 ADD CONSTRAINT chat_inquiry_evidence CHECK (inquiry_key IS NULL OR (length(inquiry_key) BETWEEN 1 AND 128 AND length(inquiry_hash)=32 AND jsonb_typeof(inquiry_cart)='array')) NOT VALID;
ALTER TABLE tezroq.chat_messages VALIDATE CONSTRAINT chat_messages_direction_evidence;
ALTER TABLE tezroq.chat_messages VALIDATE CONSTRAINT chat_inquiry_evidence;
CREATE UNIQUE INDEX CONCURRENTLY chat_inquiry_idempotency ON tezroq.chat_messages(organization_id,store_id,conversation_id,inquiry_key) WHERE inquiry_key IS NOT NULL;
-- Only a first association of an inquiry to an actual order is mutable.
GRANT UPDATE(order_id) ON tezroq.chat_messages TO tezroq_api;
-- +goose StatementBegin
CREATE FUNCTION tezroq.guard_chat_inquiry_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.order_id IS DISTINCT FROM NEW.order_id AND (OLD.inquiry_key IS NULL OR OLD.order_id IS NOT NULL OR NEW.order_id IS NULL OR NOT EXISTS (SELECT FROM tezroq.orders o JOIN tezroq.buyers b ON (b.organization_id,b.store_id,b.user_id)=(o.organization_id,o.store_id,o.actor_id) WHERE (o.organization_id,o.store_id,o.id)=(NEW.organization_id,NEW.store_id,NEW.order_id) AND b.telegram_id=NEW.telegram_id)) THEN
  RAISE EXCEPTION 'inquiry order link is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER chat_inquiry_order_link BEFORE UPDATE OF order_id ON tezroq.chat_messages FOR EACH ROW EXECUTE FUNCTION tezroq.guard_chat_inquiry_order();
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
LOCK TABLE tezroq.chat_messages IN ACCESS EXCLUSIVE MODE;
IF EXISTS (SELECT 1 FROM tezroq.chat_messages WHERE inquiry_key IS NOT NULL) THEN RAISE EXCEPTION 'preserve inquiry evidence'; END IF;
REVOKE UPDATE(order_id) ON tezroq.chat_messages FROM tezroq_api;
DROP TRIGGER chat_inquiry_order_link ON tezroq.chat_messages;
DROP FUNCTION tezroq.guard_chat_inquiry_order();
DROP INDEX tezroq.chat_inquiry_idempotency;
ALTER TABLE tezroq.chat_messages DROP CONSTRAINT chat_messages_direction_evidence, DROP CONSTRAINT chat_inquiry_evidence,
 DROP COLUMN inquiry_key,DROP COLUMN inquiry_hash,DROP COLUMN inquiry_cart,
 ADD CONSTRAINT chat_messages_check CHECK (CASE direction WHEN 'in' THEN status='received' AND update_id IS NOT NULL AND actor_id IS NULL AND client_key IS NULL ELSE status<>'received' AND update_id IS NULL AND actor_id IS NOT NULL AND client_key IS NOT NULL AND length(request_hash)=32 END);
END $$;
-- +goose StatementEnd
