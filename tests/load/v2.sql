-- Run after v1.sql. Adds what the HTTP routes need: prices, stock of every
-- variant, 10k buyer sessions and one linked Telegram seller for each store.
BEGIN;
SET LOCAL search_path = tezroq, public;
UPDATE variants SET price_minor = 10000;
CREATE TEMP TABLE receipts ON COMMIT DROP AS
SELECT v.organization_id, v.store_id, w.id warehouse_id, v.id variant_id, m.user_id
 FROM variants v JOIN warehouses w USING (organization_id,store_id) JOIN memberships m USING (organization_id,store_id)
 WHERE v.id <> md5('variant1')::uuid;
INSERT INTO stock_balances SELECT organization_id,store_id,warehouse_id,variant_id,1000,0 FROM receipts;
INSERT INTO stock_movements(organization_id,store_id,warehouse_id,variant_id,actor_id,request_key,request_hash,kind,hand_delta,reserved_delta)
 SELECT organization_id,store_id,warehouse_id,variant_id,user_id,'initial-'||variant_id,'x','receipt',1000,0 FROM receipts;
UPDATE sessions SET expires_at = now()+interval '1 day';
INSERT INTO sessions(digest,provider,external_id,expires_at)
 SELECT sha256(convert_to('buyer'||n,'UTF8')),'telegram',(1000000+n)::text,now()+interval '1 day' FROM generate_series(0,9999) n;
INSERT INTO telegram_sellers(bot_id,sender_id,organization_id,store_id,user_id)
 SELECT 1,row_number() OVER (ORDER BY split_part(s.slug,'-',2)::int),m.organization_id,m.store_id,m.user_id
 FROM memberships m JOIN stores s ON (s.organization_id,s.id)=(m.organization_id,m.store_id);
-- The first pass of the worker copies 90 days of each store. Skip it, because it
-- runs once and takes most of the CPU time of a short test.
UPDATE jobs.monitor SET stats = now();
COMMIT;
ANALYZE;
