-- +goose Up
-- Addresses are never reassigned, including names abandoned by older clients.
CREATE TABLE tezroq.store_address_history (
 slug text PRIMARY KEY,
 store_id uuid NOT NULL
);
REVOKE ALL ON tezroq.store_address_history FROM PUBLIC,tezroq_api,tezroq_worker;
INSERT INTO tezroq.store_address_history(slug,store_id) SELECT slug,id FROM tezroq.stores;
-- Earlier user-driven renames have allowlisted slug values in the audit log.
-- Keep those abandoned addresses too, without exposing audit data to runtime.
ALTER TABLE tezroq.audit_log NO FORCE ROW LEVEL SECURITY;
INSERT INTO tezroq.store_address_history(slug,store_id)
SELECT DISTINCT ON (former) former,store_id FROM (
 SELECT store_id,diff->'slug'->>'before' AS former FROM tezroq.audit_log WHERE resource='stores'
 UNION ALL
 SELECT store_id,diff->'slug'->>'after' AS former FROM tezroq.audit_log WHERE resource='stores'
) h WHERE former ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$' AND former !~ '--'
ORDER BY former,store_id ON CONFLICT DO NOTHING;
ALTER TABLE tezroq.audit_log FORCE ROW LEVEL SECURITY;

-- The global registry contains store identifiers. Only the migration-owned
-- SECURITY DEFINER functions may read or append claims; runtime roles have no
-- table grants or policies, and even the table owner is subject to RLS.
ALTER TABLE tezroq.store_address_history ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY registry_read ON tezroq.store_address_history FOR SELECT TO tezroq_migrate USING(true);
CREATE POLICY registry_insert ON tezroq.store_address_history FOR INSERT TO tezroq_migrate WITH CHECK(true);

CREATE TABLE tezroq.store_onboarding (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 address_at timestamptz,
 telegram_at timestamptz,
 telegram_skipped boolean NOT NULL DEFAULT false,
 PRIMARY KEY(organization_id,store_id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 CHECK(telegram_at IS NULL OR address_at IS NOT NULL),
 CHECK(NOT telegram_skipped OR telegram_at IS NOT NULL)
);
ALTER TABLE tezroq.store_onboarding ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON tezroq.store_onboarding FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT(organization_id,store_id),UPDATE(address_at,telegram_at,telegram_skipped) ON tezroq.store_onboarding TO tezroq_api;
CREATE POLICY tenant ON tezroq.store_onboarding USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY definer ON tezroq.store_onboarding FOR SELECT TO tezroq_migrate USING(true);
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.store_onboarding
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('address_at','telegram_at','telegram_skipped');

-- The only global lookup exposed to the runtime is a yes/no. It reveals no
-- account, tenant or shop information.
-- +goose StatementBegin
CREATE FUNCTION tezroq.store_address_available(candidate text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT candidate ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$'
 AND candidate !~ '--'
 AND candidate NOT IN ('www','admin','api','platform','mail','status','app','login','auth','support','help','static','assets','cdn','docs','blog','shop','store','shops','stores','savdo','tezroq','dashboard','billing','payment','payments','webhook','webhooks','ns1','ns2','smtp','imap','ftp','localhost','dev','test','staging','demo','monitor','health')
 AND NOT EXISTS(SELECT FROM tezroq.store_address_history WHERE slug=candidate)
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.store_address_available(text) FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.store_address_available(text) TO tezroq_api;

-- Old settings clients still work until an owner claims a permanent address.
-- They cannot recycle another shop's former address or take a reserved host.
-- The unique registry is the concurrency authority, not the availability read.
-- +goose StatementBegin
CREATE FUNCTION tezroq.remember_store_address() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.slug=OLD.slug THEN RETURN NEW; END IF;
  IF EXISTS(SELECT FROM tezroq.store_onboarding WHERE organization_id=OLD.organization_id AND store_id=OLD.id AND address_at IS NOT NULL) THEN
   RAISE EXCEPTION 'claimed address is permanent' USING ERRCODE='23514',CONSTRAINT='store_address_locked';
  END IF;
 END IF;
 IF NOT tezroq.store_address_available(NEW.slug) THEN
  RAISE EXCEPTION 'address unavailable' USING ERRCODE='23505',CONSTRAINT='stores_slug';
 END IF;
 INSERT INTO tezroq.store_address_history(slug,store_id) VALUES(NEW.slug,NEW.id)
 ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN
  RAISE EXCEPTION 'address unavailable' USING ERRCODE='23505',CONSTRAINT='stores_slug';
 END IF;
 RETURN NEW;
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.remember_store_address() FROM PUBLIC,tezroq_api,tezroq_worker;
CREATE TRIGGER remember_address AFTER INSERT OR UPDATE OF slug ON tezroq.stores
 FOR EACH ROW EXECUTE FUNCTION tezroq.remember_store_address();

-- +goose Down
-- Never drop the address history after a store has claimed or changed names.
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.stores,tezroq.store_onboarding,tezroq.store_address_history IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.store_onboarding NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.store_onboarding)
 OR EXISTS(SELECT FROM tezroq.store_address_history h LEFT JOIN tezroq.stores s ON s.id=h.store_id AND s.slug=h.slug WHERE s.id IS NULL) THEN
  RAISE EXCEPTION 'store address history or onboarding evidence exists; roll forward';
 END IF;
 DROP TRIGGER remember_address ON tezroq.stores;
 DROP FUNCTION tezroq.remember_store_address();
 DROP FUNCTION tezroq.store_address_available(text);
 DROP TABLE tezroq.store_onboarding,tezroq.store_address_history;
END $$;
-- +goose StatementEnd
