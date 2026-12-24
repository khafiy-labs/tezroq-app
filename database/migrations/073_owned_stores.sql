-- +goose NO TRANSACTION
-- +goose Up
-- The limit of owned stores is a value of the account, not a constraint, so a
-- tariff can raise it later. The API checks it under a lock of the account.
ALTER TABLE tezroq.users ADD COLUMN max_owned_stores integer NOT NULL DEFAULT 1,
 ADD CONSTRAINT owned_stores_limit CHECK (max_owned_stores >= 0) NOT VALID;
ALTER TABLE tezroq.users VALIDATE CONSTRAINT owned_stores_limit;
COMMENT ON COLUMN tezroq.users.max_owned_stores IS 'How many stores the account can own. The API role cannot change it';

-- One account can now have a row for each store that it opened.
CREATE UNIQUE INDEX CONCURRENTLY store_creations_owned ON tezroq.store_creations (user_id, organization_id, store_id);
ALTER TABLE tezroq.store_creations DROP CONSTRAINT store_creations_pkey,
 ADD CONSTRAINT store_creations_pkey PRIMARY KEY USING INDEX store_creations_owned;
COMMENT ON TABLE tezroq.store_creations IS 'The stores that each account has opened';
-- INSERT on the whole table would let the API role choose the limit of a new account.
REVOKE INSERT ON tezroq.users FROM tezroq_api;
GRANT INSERT (id, email, name) ON tezroq.users TO tezroq_api;

-- +goose Down
-- This statement fails and changes nothing if an account opened more than one store.
ALTER TABLE tezroq.store_creations DROP CONSTRAINT store_creations_pkey,
 ADD CONSTRAINT store_creations_pkey PRIMARY KEY (user_id);
COMMENT ON TABLE tezroq.store_creations IS 'The only store that each account has opened';
REVOKE INSERT (id, email, name) ON tezroq.users FROM tezroq_api;
GRANT INSERT ON tezroq.users TO tezroq_api;
ALTER TABLE tezroq.users DROP COLUMN max_owned_stores;
