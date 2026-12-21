-- +goose Up
ALTER TABLE tezroq.sessions ADD created_at timestamptz NOT NULL DEFAULT now(),
 ADD uploads integer NOT NULL DEFAULT 0, ADD organizations integer NOT NULL DEFAULT 0;
ALTER TABLE tezroq.telegram_updates ADD received_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX sessions_expiry ON tezroq.sessions(expires_at);
CREATE INDEX proofs_age ON tezroq.sessions(created_at) WHERE telegram_proof IS NOT NULL;
CREATE INDEX links_expiry ON tezroq.login_links(expires_at);
CREATE INDEX updates_age ON tezroq.telegram_updates(received_at);

-- Prefer the existing lowercase account. Keep all references valid in one transaction.
LOCK TABLE tezroq.users IN ACCESS EXCLUSIVE MODE;
CREATE TEMP TABLE merged_users ON COMMIT DROP AS
 SELECT id, canonical FROM (
 SELECT id, first_value(id) OVER (PARTITION BY lower(email) ORDER BY email=lower(email) DESC,id) canonical
 FROM tezroq.users) u WHERE id<>canonical;
CREATE UNIQUE INDEX ON merged_users(id);

-- +goose StatementBegin
DO $$
DECLARE t regclass; f record;
BEGIN
 IF NOT EXISTS (SELECT FROM merged_users) THEN RETURN; END IF;
 CREATE TEMP TABLE forced ON COMMIT DROP AS
 SELECT DISTINCT c.oid::regclass AS target FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
 WHERE k.confrelid IN ('tezroq.users'::regclass,'tezroq.memberships'::regclass) AND c.relforcerowsecurity;
 FOR t IN SELECT target FROM forced LOOP
   EXECUTE format('ALTER TABLE %s NO FORCE ROW LEVEL SECURITY',t);
 END LOOP;
 ALTER TABLE tezroq.memberships DISABLE TRIGGER USER;
 ALTER TABLE tezroq.member_scopes DISABLE TRIGGER USER;
 ALTER TABLE tezroq.invitations DISABLE TRIGGER USER;

 -- Preserve an active owner on overlap. Otherwise keep the canonical membership.
 INSERT INTO tezroq.memberships AS m(organization_id,store_id,user_id,role,blocked_at)
 SELECT DISTINCT ON (organization_id,store_id,canonical) organization_id,store_id,canonical,role,blocked_at
 FROM tezroq.memberships JOIN merged_users ON user_id=id
 ORDER BY organization_id,store_id,canonical,blocked_at NULLS FIRST,(role='owner') DESC,id
 ON CONFLICT(organization_id,store_id,user_id) DO UPDATE SET role='owner',blocked_at=NULL
 WHERE excluded.role='owner' AND excluded.blocked_at IS NULL;
 INSERT INTO tezroq.member_scopes
 SELECT organization_id,store_id,canonical,branch_id FROM tezroq.member_scopes JOIN merged_users ON user_id=id
 ON CONFLICT DO NOTHING;
 INSERT INTO tezroq.notification_preferences
 SELECT organization_id,store_id,canonical,locale,telegram,email,chat_id
 FROM tezroq.notification_preferences JOIN merged_users ON user_id=id ORDER BY id ON CONFLICT DO NOTHING;
 UPDATE tezroq.telegram_sellers s SET user_id=u.canonical FROM merged_users u WHERE s.user_id=u.id;
 UPDATE tezroq.order_history h SET assignee=u.canonical FROM merged_users u WHERE h.assignee=u.id;
 DELETE FROM tezroq.memberships m USING merged_users u WHERE m.user_id=u.id;

 -- Retain business records. Abort atomically on ambiguous idempotency keys.
 FOR f IN SELECT k.conrelid::regclass target,a.attname col FROM pg_constraint k
 JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=k.conkey[1]
 WHERE k.confrelid='tezroq.users'::regclass AND k.contype='f' LOOP
   EXECUTE format('UPDATE %s x SET %I=u.canonical FROM merged_users u WHERE x.%I=u.id',f.target,f.col,f.col);
 END LOOP;
 DELETE FROM tezroq.users x USING merged_users u WHERE x.id=u.id;
 ALTER TABLE tezroq.invitations ENABLE TRIGGER USER;
 ALTER TABLE tezroq.member_scopes ENABLE TRIGGER USER;
 ALTER TABLE tezroq.memberships ENABLE TRIGGER USER;
 FOR t IN SELECT target FROM forced LOOP
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
 END LOOP;
END $$;
-- +goose StatementEnd
UPDATE tezroq.users SET email=lower(email) WHERE email<>lower(email);
ALTER TABLE tezroq.users ADD CONSTRAINT normalized_email CHECK(email=lower(email));
CREATE UNIQUE INDEX users_lower_email ON tezroq.users(lower(email));
UPDATE tezroq.sessions SET external_id=lower(external_id) WHERE provider='email';

CREATE POLICY cleanup_updates ON tezroq.telegram_updates TO tezroq_migrate
 USING (received_at<=now()-interval '24 hours');
-- +goose StatementBegin
CREATE FUNCTION tezroq.cleanup_login() RETURNS void LANGUAGE sql SECURITY DEFINER
 SET search_path=pg_catalog,pg_temp AS $$
 UPDATE tezroq.sessions SET telegram_proof=NULL WHERE telegram_proof IS NOT NULL AND created_at<=now()-interval '5 minutes';
 DELETE FROM tezroq.sessions WHERE expires_at<=now() AND telegram_proof IS NULL;
 DELETE FROM tezroq.login_links WHERE expires_at<=now();
 DELETE FROM tezroq.telegram_updates WHERE received_at<=now()-interval '24 hours';
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.cleanup_login() FROM PUBLIC,tezroq_api;
GRANT EXECUTE ON FUNCTION tezroq.cleanup_login() TO tezroq_worker;

-- +goose Down
-- Restore a pre-migration backup to separate merged identities.
DROP FUNCTION tezroq.cleanup_login();
DROP POLICY cleanup_updates ON tezroq.telegram_updates;
DROP INDEX tezroq.users_lower_email,tezroq.sessions_expiry,tezroq.links_expiry;
ALTER TABLE tezroq.users DROP CONSTRAINT normalized_email;
ALTER TABLE tezroq.telegram_updates DROP COLUMN received_at;
ALTER TABLE tezroq.sessions DROP COLUMN created_at, DROP COLUMN uploads, DROP COLUMN organizations;
