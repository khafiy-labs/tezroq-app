-- +goose Up
-- Store-managed checkout defaults in currency minor units. Freeze advance on sale.
ALTER TABLE tezroq.stores ADD delivery_rates jsonb NOT NULL DEFAULT '{}',
 ADD advance_minor bigint NOT NULL DEFAULT 0 CHECK(advance_minor>=0);
ALTER TABLE tezroq.orders ADD required_advance bigint NOT NULL DEFAULT 0 CHECK(required_advance BETWEEN 0 AND total);
CREATE TABLE tezroq.carts(
 organization_id uuid NOT NULL, store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES tezroq.users,
 shared boolean NOT NULL, version bigint NOT NULL DEFAULT 1 CHECK(version>0),
 lines jsonb NOT NULL CHECK(jsonb_typeof(lines)='array'),
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.carts.lines IS 'Selections only. Prices reloaded at checkout';
REVOKE ALL ON tezroq.carts FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE(lines,version) ON tezroq.carts TO tezroq_api;
ALTER TABLE tezroq.carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.carts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.carts USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid AND
 (shared OR owner_id=nullif(current_setting('app.user_id',true),'')::uuid)
);
-- +goose Down
DROP TABLE tezroq.carts;
ALTER TABLE tezroq.orders DROP required_advance;
ALTER TABLE tezroq.stores DROP delivery_rates,DROP advance_minor;
