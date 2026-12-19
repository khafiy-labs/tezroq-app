-- +goose Up
CREATE TABLE tezroq.login_links (
    digest bytea PRIMARY KEY,
    email text NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes'
);
CREATE TABLE tezroq.sessions (
    digest bytea PRIMARY KEY,
    provider text NOT NULL CHECK (provider IN ('email','telegram')),
    external_id text NOT NULL,
    telegram_proof bytea UNIQUE,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '1 hour'
);
REVOKE ALL ON tezroq.login_links, tezroq.sessions FROM tezroq_worker;

-- +goose Down
DROP TABLE tezroq.sessions, tezroq.login_links;
