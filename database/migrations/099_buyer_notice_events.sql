-- +goose Up
-- Write small, immutable transactional facts, not a Telegram request.
-- Processing and delivery happen outside the sale transaction.
CREATE TABLE tezroq.buyer_notice_events (
 organization_id uuid NOT NULL, store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(), event_key text NOT NULL CHECK(length(event_key) BETWEEN 1 AND 100),
 kind text NOT NULL CHECK(kind IN ('created','payment','receipt_rejected','handover','offer')),
 order_id uuid, quote_id uuid, quote_version integer,
 telegram_id text NOT NULL CHECK(telegram_id ~ '^[1-9][0-9]{0,18}$'), actor_id uuid NOT NULL REFERENCES tezroq.users,
 channel text NOT NULL DEFAULT 'telegram' CHECK(channel='telegram'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 handled_at timestamptz, outcome text CHECK(outcome IN ('queued','skipped')),
 PRIMARY KEY(organization_id,store_id,id),
 UNIQUE(organization_id,store_id,event_key,telegram_id,channel),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 FOREIGN KEY(organization_id,store_id,order_id) REFERENCES tezroq.orders,
 FOREIGN KEY(organization_id,store_id,quote_id) REFERENCES tezroq.quotes,
 CHECK((kind='offer')=(quote_id IS NOT NULL AND quote_version IS NOT NULL)),
 CHECK((kind='offer')=(order_id IS NULL)),
 CHECK((handled_at IS NULL)=(outcome IS NULL))
);
CREATE INDEX buyer_notice_pending ON tezroq.buyer_notice_events(next_attempt_at,created_at,id) WHERE handled_at IS NULL;
REVOKE ALL ON tezroq.buyer_notice_events FROM PUBLIC,tezroq_worker,tezroq_api;
GRANT SELECT,INSERT,UPDATE(handled_at,outcome,next_attempt_at) ON tezroq.buyer_notice_events TO tezroq_api;
ALTER TABLE tezroq.buyer_notice_events ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY queue ON tezroq.buyer_notice_events TO tezroq_migrate USING (true);
CREATE POLICY tenant ON tezroq.buyer_notice_events USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid);
-- +goose StatementBegin
CREATE FUNCTION tezroq.capture_buyer_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE o uuid; q uuid; v integer; a uuid; recipient text; k text; event text;
BEGIN
 IF TG_TABLE_NAME='order_history' THEN
  IF NEW.version=1 THEN k:='created';
  ELSIF NEW.status='completed' AND NEW.previous_status='ready' AND NOT EXISTS(
   SELECT FROM tezroq.pickup_fulfillments p WHERE (p.organization_id,p.store_id,p.order_id)=(NEW.organization_id,NEW.store_id,NEW.order_id)
  ) AND NOT EXISTS(SELECT FROM tezroq.courier_fulfillments f WHERE (f.organization_id,f.store_id,f.order_id)=(NEW.organization_id,NEW.store_id,NEW.order_id)) THEN k:='handover';
  ELSE RETURN NEW; END IF;
  o:=NEW.order_id; a:=NEW.actor_id; event:=k||':'||o;
 ELSIF TG_TABLE_NAME='payments' THEN
  IF NEW.method='fake' THEN RETURN NEW; END IF;
  o:=NEW.order_id; a:=NEW.actor_id; k:='payment'; event:=k||':'||NEW.id;
 ELSIF TG_TABLE_NAME='receipt_reviews' THEN
  IF NEW.decision<>'rejected' THEN RETURN NEW; END IF;
  SELECT order_id INTO o FROM tezroq.payment_attempts WHERE (organization_id,store_id,id)=(NEW.organization_id,NEW.store_id,NEW.attempt_id);
  a:=NEW.reviewer_id; k:='receipt_rejected'; event:=k||':'||NEW.attempt_id;
 ELSIF TG_TABLE_NAME='pickup_fulfillments' THEN
  IF NEW.handed_at IS NULL OR OLD.handed_at IS NOT NULL THEN RETURN NEW; END IF;
  o:=NEW.order_id; a:=NEW.handed_by; k:='handover'; event:=k||':'||o;
 ELSIF TG_TABLE_NAME='courier_fulfillments' THEN
  IF NEW.delivered_at IS NULL OR OLD.delivered_at IS NOT NULL THEN RETURN NEW; END IF;
  o:=NEW.order_id; a:=NEW.assignee; k:='handover'; event:=k||':'||o;
 ELSIF TG_TABLE_NAME='quotes' THEN
  IF NEW.status<>'quoted' OR NEW.version=OLD.version OR NEW.buyer_telegram IS NULL THEN RETURN NEW; END IF;
  q:=NEW.id; v:=NEW.version; a:=NEW.actor_id; recipient:=NEW.buyer_telegram;
  k:='offer'; event:=k||':'||q||':'||v;
 ELSE RETURN NEW; END IF;
 IF o IS NOT NULL THEN
  SELECT b.telegram_id INTO recipient FROM tezroq.orders x JOIN tezroq.buyers b
    ON (b.organization_id,b.store_id,b.user_id)=(x.organization_id,x.store_id,x.actor_id)
   WHERE (x.organization_id,x.store_id,x.id)=(NEW.organization_id,NEW.store_id,o);
 END IF;
 -- A Telegram-authenticated buyer alone is not permission to send. The
 -- private chat must already have been started in this exact store.
 IF recipient IS NULL OR NOT EXISTS(SELECT FROM tezroq.buyer_chats c WHERE
  (c.organization_id,c.store_id,c.telegram_id)=(NEW.organization_id,NEW.store_id,recipient) AND c.blocked_at IS NULL) THEN RETURN NEW; END IF;
 INSERT INTO tezroq.buyer_notice_events(organization_id,store_id,event_key,kind,order_id,quote_id,quote_version,telegram_id,actor_id)
 VALUES(NEW.organization_id,NEW.store_id,event,k,o,q,v,recipient,a) ON CONFLICT DO NOTHING;
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN
 -- A notification problem cannot undo a confirmed business operation.
 RAISE WARNING 'buyer notice capture failed: %', SQLSTATE;
 RETURN NEW;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER buyer_created_notice AFTER INSERT ON tezroq.order_history FOR EACH ROW EXECUTE FUNCTION tezroq.capture_buyer_notice();
CREATE TRIGGER buyer_payment_notice AFTER INSERT ON tezroq.payments FOR EACH ROW EXECUTE FUNCTION tezroq.capture_buyer_notice();
CREATE TRIGGER buyer_rejected_notice AFTER INSERT ON tezroq.receipt_reviews FOR EACH ROW EXECUTE FUNCTION tezroq.capture_buyer_notice();
CREATE TRIGGER buyer_pickup_notice AFTER UPDATE ON tezroq.pickup_fulfillments FOR EACH ROW EXECUTE FUNCTION tezroq.capture_buyer_notice();
CREATE TRIGGER buyer_courier_notice AFTER UPDATE ON tezroq.courier_fulfillments FOR EACH ROW EXECUTE FUNCTION tezroq.capture_buyer_notice();
CREATE TRIGGER buyer_offer_notice AFTER UPDATE ON tezroq.quotes FOR EACH ROW EXECUTE FUNCTION tezroq.capture_buyer_notice();
-- Scan only identifiers across tenants, as with claim_chat_message. The API
-- locks each event inside its trusted, scoped transaction before queuing it.
-- +goose StatementBegin
CREATE FUNCTION tezroq.next_buyer_notice() RETURNS TABLE(org uuid,shop uuid,event_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT organization_id,store_id,id FROM tezroq.buyer_notice_events WHERE handled_at IS NULL AND next_attempt_at<=clock_timestamp() ORDER BY next_attempt_at,created_at,id LIMIT 1
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.next_buyer_notice() FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.next_buyer_notice() TO tezroq_api;
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 IF EXISTS(SELECT FROM tezroq.buyer_notice_events) THEN RAISE EXCEPTION 'buyer notices exist; roll forward'; END IF;
END $$;
-- +goose StatementEnd
DROP FUNCTION tezroq.next_buyer_notice();
DROP TRIGGER buyer_offer_notice ON tezroq.quotes;
DROP TRIGGER buyer_courier_notice ON tezroq.courier_fulfillments;
DROP TRIGGER buyer_pickup_notice ON tezroq.pickup_fulfillments;
DROP TRIGGER buyer_rejected_notice ON tezroq.receipt_reviews;
DROP TRIGGER buyer_payment_notice ON tezroq.payments;
DROP TRIGGER buyer_created_notice ON tezroq.order_history;
DROP FUNCTION tezroq.capture_buyer_notice();
DROP TABLE tezroq.buyer_notice_events;
