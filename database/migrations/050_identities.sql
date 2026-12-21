-- +goose Up
-- One user can log in with an email link, Google and Telegram.
CREATE TABLE tezroq.identities (
 provider text NOT NULL CHECK(provider IN ('google','telegram')),
 external_id text NOT NULL CHECK(external_id<>''),
 user_id uuid NOT NULL REFERENCES tezroq.users,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(provider,external_id),
 UNIQUE(user_id,provider)
);
REVOKE ALL ON tezroq.identities FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE(user_id) ON tezroq.identities TO tezroq_api;

-- Telegram confirms no email. The name identifies such a user in the staff list.
ALTER TABLE tezroq.users ALTER COLUMN email DROP NOT NULL, ADD COLUMN name text;
GRANT UPDATE(email) ON tezroq.users TO tezroq_api;

-- The external_id of a 'user' session is users.id. It serves users without an email.
ALTER TABLE tezroq.sessions DROP CONSTRAINT sessions_provider_check,
 ADD CONSTRAINT session_provider CHECK(provider IN ('email','telegram','user')) NOT VALID;
ALTER TABLE tezroq.sessions VALIDATE CONSTRAINT session_provider;

-- +goose Down
DELETE FROM tezroq.sessions WHERE provider='user';
ALTER TABLE tezroq.sessions DROP CONSTRAINT session_provider,
 ADD CONSTRAINT sessions_provider_check CHECK(provider IN ('email','telegram'));
DROP TABLE tezroq.identities;
-- Business records refer to these users, so keep the rows.
UPDATE tezroq.users SET email=id::text||'@telegram.invalid' WHERE email IS NULL;
REVOKE UPDATE(email) ON tezroq.users FROM tezroq_api;
ALTER TABLE tezroq.users DROP COLUMN name, ALTER COLUMN email SET NOT NULL;
