-- +goose NO TRANSACTION
-- +goose Up
CREATE INDEX CONCURRENTLY sessions_expiry ON tezroq.sessions(expires_at);
CREATE INDEX CONCURRENTLY proofs_age ON tezroq.sessions(created_at) WHERE telegram_proof IS NOT NULL;
CREATE INDEX CONCURRENTLY links_expiry ON tezroq.login_links(expires_at);
CREATE INDEX CONCURRENTLY updates_age ON tezroq.telegram_updates(received_at);
CREATE UNIQUE INDEX CONCURRENTLY users_lower_email ON tezroq.users(lower(email));

-- +goose Down
DROP INDEX CONCURRENTLY tezroq.users_lower_email;
DROP INDEX CONCURRENTLY tezroq.updates_age;
DROP INDEX CONCURRENTLY tezroq.links_expiry;
DROP INDEX CONCURRENTLY tezroq.proofs_age;
DROP INDEX CONCURRENTLY tezroq.sessions_expiry;
