-- +goose Up
-- What the owner typed in the opening flow and did not finish. store_setups
-- cannot keep it, because its key is a store, and this row is older than the
-- store. A save each second would also fill the audit log of that table.
CREATE TABLE tezroq.opening_drafts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES tezroq.users,
 organization_id uuid,
 store_id uuid,
 creation_key uuid NOT NULL DEFAULT gen_random_uuid(),
 sections jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(sections)='object' AND octet_length(sections::text)<=65536),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores,
 CHECK ((organization_id IS NULL)=(store_id IS NULL)),
 UNIQUE (organization_id,store_id),
 CONSTRAINT opening_drafts_account EXCLUDE USING btree (user_id WITH =) WHERE (store_id IS NULL)
);
COMMENT ON TABLE tezroq.opening_drafts IS 'Typed values of the opening flow. One row for an account before its store exists, then one row for the store. The launch deletes it';
COMMENT ON COLUMN tezroq.opening_drafts.user_id IS 'The owner who started the draft';
COMMENT ON COLUMN tezroq.opening_drafts.store_id IS 'NULL until the creation of the store moves the row to it';
COMMENT ON COLUMN tezroq.opening_drafts.creation_key IS 'Idempotency-Key for the creation of the store. It opens one store, whatever name the request has';
COMMENT ON COLUMN tezroq.opening_drafts.sections IS 'Section name to version and values. internal/commerce/setup/draft.go has the fields. Never a token';
REVOKE ALL ON tezroq.opening_drafts FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT(user_id,organization_id,store_id),UPDATE(organization_id,store_id,sections,updated_at) ON tezroq.opening_drafts TO tezroq_api;
ALTER TABLE tezroq.opening_drafts ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY account ON tezroq.opening_drafts TO tezroq_api USING (
 store_id IS NULL AND user_id=nullif(current_setting('app.actor_id',true),'')::uuid);
-- An employee and a platform admin with support access have no owner membership.
CREATE POLICY owner ON tezroq.opening_drafts TO tezroq_api USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid
 AND EXISTS (SELECT FROM tezroq.memberships m WHERE m.organization_id=opening_drafts.organization_id AND m.store_id=opening_drafts.store_id
  AND m.user_id=nullif(current_setting('app.actor_id',true),'')::uuid AND m.role='owner' AND m.blocked_at IS NULL));
CREATE POLICY definer ON tezroq.opening_drafts TO tezroq_migrate USING(true);

-- A launched store never returns to the flow, so its draft has no use.
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.record_launch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE tezroq.store_setups SET launched_at=NEW.created_at
  WHERE organization_id=NEW.organization_id AND store_id=NEW.store_id AND launched_at IS NULL;
 DELETE FROM tezroq.opening_drafts WHERE organization_id=NEW.organization_id AND store_id=NEW.store_id;
 RETURN NULL;
END
$$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.record_launch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE tezroq.store_setups SET launched_at=NEW.created_at
  WHERE organization_id=NEW.organization_id AND store_id=NEW.store_id AND launched_at IS NULL;
 RETURN NULL;
END
$$;
-- +goose StatementEnd
DROP TABLE tezroq.opening_drafts;
