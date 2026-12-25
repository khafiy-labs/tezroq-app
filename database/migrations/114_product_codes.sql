-- +goose Up
-- Each SKU that the store used, with its only product. The row stays after a
-- delete, an archive or another code, so no other product can take the SKU.
CREATE TABLE tezroq.sku_history (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 sku text NOT NULL,
 product_id uuid NOT NULL,
 PRIMARY KEY(organization_id,store_id,sku),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.sku_history.product_id IS 'The product can be deleted, so there is no foreign key';
CREATE TABLE tezroq.sku_counters (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 last bigint NOT NULL DEFAULT 0 CHECK(last>=0),
 PRIMARY KEY(organization_id,store_id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.sku_counters.last IS 'Number of the last SKU that the server gave in this store';
REVOKE ALL ON tezroq.sku_history,tezroq.sku_counters FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT ON tezroq.sku_history TO tezroq_api;
ALTER TABLE tezroq.sku_history ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.sku_counters ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.sku_history FOR SELECT TO tezroq_api USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY definer ON tezroq.sku_history TO tezroq_migrate USING(true);
CREATE POLICY definer ON tezroq.sku_counters TO tezroq_migrate USING(true);

-- A new variant with an empty SKU gets the next free number of the store. The
-- lock of the counter makes parallel requests wait. The primary key of the
-- history decides between two requests with the same SKU.
-- +goose StatementBegin
CREATE FUNCTION tezroq.claim_sku() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE n bigint;
BEGIN
 IF TG_OP='UPDATE' AND NEW.sku IS NOT DISTINCT FROM OLD.sku THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' AND coalesce(NEW.sku,'')='' THEN
  INSERT INTO tezroq.sku_counters(organization_id,store_id) VALUES(NEW.organization_id,NEW.store_id) ON CONFLICT DO NOTHING;
  SELECT last INTO STRICT n FROM tezroq.sku_counters WHERE organization_id=NEW.organization_id AND store_id=NEW.store_id FOR UPDATE;
  -- A seller can type a code that looks like the next one, so skip the used codes.
  LOOP
   n := n+1;
   NEW.sku := 'T-'||n;
   INSERT INTO tezroq.sku_history(organization_id,store_id,sku,product_id)
   VALUES(NEW.organization_id,NEW.store_id,NEW.sku,NEW.product_id) ON CONFLICT DO NOTHING;
   EXIT WHEN FOUND;
  END LOOP;
  UPDATE tezroq.sku_counters SET last=n WHERE organization_id=NEW.organization_id AND store_id=NEW.store_id;
  RETURN NEW;
 END IF;
 INSERT INTO tezroq.sku_history AS h(organization_id,store_id,sku,product_id)
 VALUES(NEW.organization_id,NEW.store_id,NEW.sku,NEW.product_id)
 ON CONFLICT(organization_id,store_id,sku) DO UPDATE SET product_id=h.product_id WHERE h.product_id=excluded.product_id;
 IF NOT FOUND THEN
  RAISE EXCEPTION 'another product used this SKU' USING ERRCODE='23505',CONSTRAINT='sku_history_pkey';
 END IF;
 RETURN NEW;
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.claim_sku() FROM PUBLIC,tezroq_api,tezroq_worker;
-- The lock of the trigger stops new codes until the history has the old ones.
CREATE TRIGGER claim_sku BEFORE INSERT OR UPDATE OF sku ON tezroq.variants
 FOR EACH ROW EXECUTE FUNCTION tezroq.claim_sku();
ALTER TABLE tezroq.variants NO FORCE ROW LEVEL SECURITY;
INSERT INTO tezroq.sku_history(organization_id,store_id,sku,product_id)
SELECT organization_id,store_id,sku,product_id FROM tezroq.variants;
ALTER TABLE tezroq.variants FORCE ROW LEVEL SECURITY;

-- A request without a SKU has nothing unique in its body. The key of the client
-- finds the product of the first request after a lost answer.
CREATE TABLE tezroq.product_requests (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 user_id uuid NOT NULL REFERENCES tezroq.users,
 key text NOT NULL CHECK(char_length(key) BETWEEN 1 AND 128),
 digest bytea NOT NULL CHECK(length(digest)=32),
 product_id uuid NOT NULL DEFAULT gen_random_uuid(),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,store_id,user_id,key),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.product_requests.key IS 'The Idempotency-Key header';
COMMENT ON COLUMN tezroq.product_requests.digest IS 'SHA-256 of the request. The same key with another request is a conflict';
COMMENT ON COLUMN tezroq.product_requests.product_id IS 'The identifier of the product that the request creates. The row stays after a delete';
REVOKE ALL ON tezroq.product_requests FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.product_requests TO tezroq_api;
ALTER TABLE tezroq.product_requests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.product_requests USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);

-- +goose Down
-- Without the history an earlier SKU can go to another product.
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.variants,tezroq.sku_history IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.variants NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.sku_history h WHERE NOT EXISTS(SELECT FROM tezroq.variants v
  WHERE v.organization_id=h.organization_id AND v.store_id=h.store_id AND v.sku=h.sku)) THEN
  RAISE EXCEPTION 'the history has a SKU of a deleted variant; roll forward';
 END IF;
 ALTER TABLE tezroq.variants FORCE ROW LEVEL SECURITY;
 DROP TRIGGER claim_sku ON tezroq.variants;
 DROP FUNCTION tezroq.claim_sku();
 DROP TABLE tezroq.product_requests,tezroq.sku_counters,tezroq.sku_history;
END $$;
-- +goose StatementEnd
