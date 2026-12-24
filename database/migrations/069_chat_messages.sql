-- +goose NO TRANSACTION
-- +goose Up
-- One conversation of a store with one Telegram account. tezroq.buyers gives
-- the customer profile, so a merge of customers needs no change here.
CREATE TABLE tezroq.chat_conversations (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 telegram_id text NOT NULL CHECK (telegram_id ~ '^[1-9][0-9]{0,18}$'),
 telegram_name text NOT NULL DEFAULT '' CHECK (length(telegram_name)<=130),
 status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
 bot_id bigint,
 last_seq bigint NOT NULL DEFAULT 0,
 read_seq bigint NOT NULL DEFAULT 0,
 unread integer NOT NULL DEFAULT 0 CHECK (unread>=0),
 last_message_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (organization_id,store_id,id),
 UNIQUE (organization_id,store_id,telegram_id),
 UNIQUE (organization_id,store_id,id,telegram_id),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.chat_conversations.telegram_name IS 'Name that the buyer chose in Telegram. It proves nothing';
COMMENT ON COLUMN tezroq.chat_conversations.bot_id IS 'Bot of the last message from the buyer. An answer goes there first';
COMMENT ON COLUMN tezroq.chat_conversations.last_seq IS 'Sequence of the newest message. Assigned under the row lock, so it has commit order';
COMMENT ON COLUMN tezroq.chat_conversations.unread IS 'Messages of the buyer after read_seq';

CREATE TABLE tezroq.chat_messages (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 conversation_id uuid NOT NULL,
 seq bigint NOT NULL,
 direction text NOT NULL CHECK (direction IN ('in','out')),
 bot_id bigint NOT NULL CHECK (bot_id>0),
 telegram_id text NOT NULL,
 order_id uuid,
 body text NOT NULL CHECK (length(body)<=4096),
 reply_to_id uuid,
 actor_id uuid REFERENCES tezroq.users,
 client_key text CHECK (length(client_key) BETWEEN 1 AND 128),
 request_hash bytea,
 update_id bigint,
 telegram_message_id bigint,
 status text NOT NULL CHECK (status IN ('received','pending','sending','retry','sent','failed','uncertain')),
 error_code text NOT NULL DEFAULT '',
 attempts integer NOT NULL DEFAULT 0,
 next_attempt_at timestamptz,
 lease_until timestamptz,
 sent_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (organization_id,store_id,id),
 UNIQUE (organization_id,store_id,conversation_id,seq),
 UNIQUE (organization_id,store_id,conversation_id,actor_id,client_key),
 UNIQUE (bot_id,update_id),
 FOREIGN KEY (organization_id,store_id,conversation_id,telegram_id)
  REFERENCES tezroq.chat_conversations(organization_id,store_id,id,telegram_id) ON DELETE CASCADE,
 FOREIGN KEY (organization_id,store_id,order_id) REFERENCES tezroq.orders,
 FOREIGN KEY (organization_id,store_id,reply_to_id) REFERENCES tezroq.chat_messages ON DELETE SET NULL (reply_to_id),
 CHECK (CASE direction WHEN 'in' THEN status='received' AND update_id IS NOT NULL AND actor_id IS NULL AND client_key IS NULL
  ELSE status<>'received' AND update_id IS NULL AND actor_id IS NOT NULL AND client_key IS NOT NULL AND length(request_hash)=32 END),
 CHECK ((status='sending')=(lease_until IS NOT NULL)),
 CHECK (status NOT IN ('pending','retry','sending') OR next_attempt_at IS NOT NULL)
);
COMMENT ON COLUMN tezroq.chat_messages.status IS 'sent means only that the Telegram API accepted the message. uncertain means that Telegram gave no answer, so nothing sends it again without a person';
COMMENT ON COLUMN tezroq.chat_messages.lease_until IS 'A process that stops during a send leaves an old lease. The message then becomes uncertain';
COMMENT ON COLUMN tezroq.chat_messages.update_id IS 'Telegram update of an incoming message. A repeated webhook cannot store it twice';

-- Chat photos have their own table and object keys. They are never product
-- media and never a payment receipt.
CREATE TABLE tezroq.chat_photos (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 conversation_id uuid,
 message_id uuid,
 owner_id uuid REFERENCES tezroq.users,
 file_id text CHECK (length(file_id) BETWEEN 1 AND 512),
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','failed')),
 error_code text NOT NULL DEFAULT '',
 mime text,
 width integer,
 height integer,
 attempts integer NOT NULL DEFAULT 0,
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 lease_until timestamptz,
 expires_at timestamptz,
 PRIMARY KEY (organization_id,store_id,id),
 UNIQUE (organization_id,store_id,message_id),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores,
 FOREIGN KEY (organization_id,store_id,conversation_id) REFERENCES tezroq.chat_conversations,
 FOREIGN KEY (organization_id,store_id,message_id) REFERENCES tezroq.chat_messages,
 CHECK ((message_id IS NULL)=(expires_at IS NOT NULL)),
 CHECK (status<>'ready' OR mime IS NOT NULL AND width IS NOT NULL AND height IS NOT NULL)
);
COMMENT ON COLUMN tezroq.chat_photos.file_id IS 'Telegram file of an incoming photo. NULL for an upload of the store';
COMMENT ON COLUMN tezroq.chat_photos.expires_at IS 'When the cleanup deletes a photo without a message. The row stays until its objects are gone';

CREATE INDEX CONCURRENTLY chat_inbox ON tezroq.chat_conversations(organization_id,store_id,last_message_at DESC,id DESC) WHERE last_message_at IS NOT NULL;
CREATE INDEX CONCURRENTLY chat_due ON tezroq.chat_messages(next_attempt_at) WHERE status IN ('pending','retry','sending');
CREATE INDEX CONCURRENTLY chat_queue ON tezroq.chat_messages(conversation_id,seq) WHERE status IN ('pending','retry','sending');
CREATE INDEX CONCURRENTLY chat_telegram_message ON tezroq.chat_messages(bot_id,telegram_id,telegram_message_id) WHERE telegram_message_id IS NOT NULL;
CREATE INDEX CONCURRENTLY chat_replies ON tezroq.chat_messages(organization_id,store_id,reply_to_id) WHERE reply_to_id IS NOT NULL;
CREATE INDEX CONCURRENTLY chat_retention ON tezroq.chat_messages(created_at);
CREATE INDEX CONCURRENTLY chat_photo_due ON tezroq.chat_photos(next_attempt_at) WHERE status='pending';
CREATE INDEX CONCURRENTLY chat_photo_expiry ON tezroq.chat_photos(expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX CONCURRENTLY chat_photo_conversation ON tezroq.chat_photos(organization_id,store_id,conversation_id);

REVOKE ALL ON tezroq.chat_conversations,tezroq.chat_messages,tezroq.chat_photos FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,DELETE ON tezroq.chat_conversations TO tezroq_api;
GRANT UPDATE(telegram_name,status,bot_id,last_seq,read_seq,unread,last_message_at,updated_at) ON tezroq.chat_conversations TO tezroq_api;
GRANT SELECT,INSERT ON tezroq.chat_messages TO tezroq_api;
GRANT UPDATE(status,error_code,attempts,next_attempt_at,lease_until,sent_at,telegram_message_id) ON tezroq.chat_messages TO tezroq_api;
GRANT SELECT,INSERT ON tezroq.chat_photos TO tezroq_api;
GRANT UPDATE(conversation_id,message_id,status,error_code,mime,width,height,next_attempt_at,lease_until,expires_at) ON tezroq.chat_photos TO tezroq_api;
ALTER TABLE tezroq.chat_conversations ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.chat_messages ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.chat_photos ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.chat_conversations USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY tenant ON tezroq.chat_messages USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY tenant ON tezroq.chat_photos USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
-- An answer to a message names its store. The webhook knows only the bot and the sender.
CREATE POLICY telegram_sender ON tezroq.chat_messages FOR SELECT TO tezroq_api USING (
 bot_id=nullif(current_setting('app.telegram_bot',true),'')::bigint
 AND telegram_id=nullif(current_setting('app.telegram_sender',true),''));
-- The functions below serve the queue of all stores.
CREATE POLICY queue ON tezroq.chat_conversations TO tezroq_migrate USING (true);
CREATE POLICY queue ON tezroq.chat_messages TO tezroq_migrate USING (true);
CREATE POLICY queue ON tezroq.chat_photos TO tezroq_migrate USING (true);

-- A conversation sends one message at a time, in order. A bot that must wait
-- sends nothing. An old lease comes back as stale and must not be sent again.
-- +goose StatementBegin
CREATE FUNCTION tezroq.claim_chat_message()
RETURNS TABLE(org uuid,shop uuid,message uuid,lease timestamptz,stale boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 UPDATE tezroq.chat_messages m SET status='sending',attempts=m.attempts+1,lease_until=clock_timestamp()+interval '90 seconds'
 FROM (SELECT q.organization_id,q.store_id,q.id,q.status='sending' AS stale FROM tezroq.chat_messages q
  WHERE q.status IN ('pending','retry','sending') AND CASE WHEN q.status='sending' THEN q.lease_until<=now()
   ELSE q.next_attempt_at<=now()
    AND NOT EXISTS (SELECT FROM tezroq.chat_messages e WHERE e.conversation_id=q.conversation_id AND e.seq<q.seq AND e.status IN ('pending','retry','sending'))
    AND NOT EXISTS (SELECT FROM tezroq.chat_messages l WHERE l.bot_id=q.bot_id AND l.status='retry' AND l.error_code='BOT_RATE_LIMITED' AND l.next_attempt_at>now()) END
  ORDER BY q.next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED) d
 WHERE (m.organization_id,m.store_id,m.id)=(d.organization_id,d.store_id,d.id)
 RETURNING m.organization_id,m.store_id,m.id,m.lease_until,d.stale
$$;
-- +goose StatementEnd

-- A download can run twice without harm, so an old lease is simply due again.
-- +goose StatementBegin
CREATE FUNCTION tezroq.claim_chat_photo()
RETURNS TABLE(org uuid,shop uuid,photo uuid,lease timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 UPDATE tezroq.chat_photos p SET attempts=p.attempts+1,lease_until=clock_timestamp()+interval '90 seconds'
 FROM (SELECT q.organization_id,q.store_id,q.id FROM tezroq.chat_photos q
  WHERE q.status='pending' AND q.file_id IS NOT NULL AND q.message_id IS NOT NULL AND q.next_attempt_at<=now()
   AND (q.lease_until IS NULL OR q.lease_until<=now())
  ORDER BY q.next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED) d
 WHERE (p.organization_id,p.store_id,p.id)=(d.organization_id,d.store_id,d.id)
 RETURNING p.organization_id,p.store_id,p.id,p.lease_until
$$;
-- +goose StatementEnd

-- Delete the objects in the transaction of this call, as with take_expired_media.
-- +goose StatementBegin
CREATE FUNCTION tezroq.take_expired_chat_photo() RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 DELETE FROM tezroq.chat_photos WHERE (organization_id,store_id,id) IN
 (SELECT organization_id,store_id,id FROM tezroq.chat_photos
  WHERE expires_at<=now() AND (lease_until IS NULL OR lease_until<=now())
  ORDER BY expires_at LIMIT 1 FOR UPDATE SKIP LOCKED)
 RETURNING organization_id::text||'/'||store_id::text||'/chat/'||id::text
$$;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE FUNCTION tezroq.expire_chats(days integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
 old uuid[];
BEGIN
 IF days IS NULL OR days<30 THEN RAISE EXCEPTION 'chat retention is too short'; END IF;
 SELECT array_agg(id) INTO old FROM (SELECT id FROM tezroq.chat_messages
  WHERE created_at<now()-days*interval '1 day' AND status<>'sending' ORDER BY created_at LIMIT 500 FOR UPDATE SKIP LOCKED) x;
 IF old IS NOT NULL THEN
  UPDATE tezroq.chat_photos SET message_id=NULL,expires_at=now() WHERE message_id=ANY(old);
  DELETE FROM tezroq.chat_messages WHERE id=ANY(old);
 END IF;
 DELETE FROM tezroq.chat_conversations WHERE id IN (SELECT c.id FROM tezroq.chat_conversations c
  WHERE c.updated_at<now()-days*interval '1 day'
  AND NOT EXISTS (SELECT FROM tezroq.chat_messages m WHERE (m.organization_id,m.store_id,m.conversation_id)=(c.organization_id,c.store_id,c.id))
  AND NOT EXISTS (SELECT FROM tezroq.chat_photos p WHERE (p.organization_id,p.store_id,p.conversation_id)=(c.organization_id,c.store_id,c.id))
  LIMIT 500 FOR UPDATE SKIP LOCKED);
 RETURN coalesce(cardinality(old),0);
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.claim_chat_message(),tezroq.claim_chat_photo(),tezroq.take_expired_chat_photo(),tezroq.expire_chats(integer) FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.claim_chat_message(),tezroq.claim_chat_photo(),tezroq.take_expired_chat_photo(),tezroq.expire_chats(integer) TO tezroq_api;

-- The audit log never gets the text of a message.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON tezroq.chat_conversations
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('status');
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.chat_messages
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('direction','order_id','status');

INSERT INTO tezroq.permissions(code,description) VALUES
 ('chat.read','Mijoz yozishmalarini ko‘rish'),('chat.write','Mijozga javob yozish'),('chat.delete','Yozishmani o‘chirish');
INSERT INTO tezroq.role_permissions(role,permission,scope) VALUES
 ('owner','chat.read','store'),('owner','chat.write','store'),('owner','chat.delete','store'),
 ('admin','chat.read','store'),('admin','chat.write','store'),('admin','chat.delete','store'),
 ('seller','chat.read','store'),('seller','chat.write','store');

-- +goose Down
-- An empty migration can be reverted. Messages of buyers must not be lost.
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.chat_messages,tezroq.chat_photos IN ACCESS EXCLUSIVE MODE;
 IF EXISTS (SELECT FROM tezroq.chat_messages) OR EXISTS (SELECT FROM tezroq.chat_photos) THEN
  RAISE EXCEPTION 'chat messages exist; roll forward';
 END IF;
 DROP FUNCTION tezroq.claim_chat_message(),tezroq.claim_chat_photo(),tezroq.take_expired_chat_photo(),tezroq.expire_chats(integer);
 DROP TABLE tezroq.chat_photos,tezroq.chat_messages,tezroq.chat_conversations;
 DELETE FROM tezroq.role_permissions WHERE permission IN ('chat.read','chat.write','chat.delete');
 DELETE FROM tezroq.permissions WHERE code IN ('chat.read','chat.write','chat.delete');
END $$;
-- +goose StatementEnd
