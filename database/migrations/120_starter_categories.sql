-- +goose Up
-- The categories that the server suggests to a new store. The category itself is
-- a usual row of tezroq.categories with the name of the seller. A row here stays
-- after the seller deletes the category, so nothing creates the category again.
CREATE TABLE tezroq.starter_categories (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 key text NOT NULL CHECK(key ~ '^[a-z]+\.[a-z_]+$'),
 category_id uuid,
 position integer NOT NULL CHECK(position>0),
 name_uz text NOT NULL CHECK(btrim(name_uz)<>''),
 name_ru text NOT NULL CHECK(btrim(name_ru)<>''),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,store_id,key),
 UNIQUE(organization_id,store_id,category_id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 -- The database clears the link in each delete, also in one of an older API.
 FOREIGN KEY(organization_id,store_id,category_id) REFERENCES tezroq.categories ON DELETE SET NULL (category_id)
);
COMMENT ON TABLE tezroq.starter_categories IS 'Starter categories that the store received. An older store has no rows';
COMMENT ON COLUMN tezroq.starter_categories.key IS 'Permanent internal key, for example clothing.dresses. The server never shows it and never changes it';
COMMENT ON COLUMN tezroq.starter_categories.category_id IS 'The category. NULL means that the seller deleted it, and the server must not create it again';
COMMENT ON COLUMN tezroq.starter_categories.position IS 'Order in the list of the business type, from 1';
COMMENT ON COLUMN tezroq.starter_categories.name_uz IS 'Uzbek name. If the name of the category is not name_uz and not name_ru, the seller changed it by hand, and the translations do not apply';
COMMENT ON COLUMN tezroq.starter_categories.name_ru IS 'Russian name. The rule of name_uz applies';
REVOKE ALL ON tezroq.starter_categories FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,DELETE,INSERT(organization_id,store_id,key,category_id,position,name_uz,name_ru) ON tezroq.starter_categories TO tezroq_api;
ALTER TABLE tezroq.starter_categories ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.starter_categories USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);

-- +goose Down
-- The categories stay as usual categories of the seller.
DROP TABLE tezroq.starter_categories;
