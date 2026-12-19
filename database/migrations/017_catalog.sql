-- +goose Up

CREATE TABLE tezroq.categories (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 name text NOT NULL CHECK (btrim(name)<>''),
 parent_id uuid,
 CHECK(parent_id<>id),
 FOREIGN KEY(organization_id,store_id,parent_id) REFERENCES tezroq.categories
);
REVOKE ALL ON tezroq.categories FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.categories TO tezroq_api;
ALTER TABLE tezroq.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.categories USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);

CREATE TABLE tezroq.products (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 category_id uuid NOT NULL,
 name text NOT NULL CHECK (btrim(name)<>''),
 unit text NOT NULL CHECK (btrim(unit)<>''),
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(organization_id,store_id,category_id) REFERENCES tezroq.categories
);
REVOKE ALL ON tezroq.products FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.products TO tezroq_api;
ALTER TABLE tezroq.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.products USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);

CREATE TABLE tezroq.variants (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 product_id uuid NOT NULL,
 sku text NOT NULL CHECK (btrim(sku)<>'' AND sku=btrim(sku)),
 barcode text,
 -- Canonical ordered attribute/value pairs, empty for the hidden default.
 combination text[] NOT NULL CHECK(cardinality(combination)%2=0),
 UNIQUE(organization_id,store_id,sku),
 UNIQUE(organization_id,store_id,product_id,combination),
 FOREIGN KEY(organization_id,store_id,product_id) REFERENCES tezroq.products
);
REVOKE ALL ON tezroq.variants FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.variants TO tezroq_api;
ALTER TABLE tezroq.variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.variants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.variants USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);

CREATE TABLE tezroq.attributes (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 name text NOT NULL CHECK (btrim(name)<>''),
 UNIQUE(organization_id,store_id,name)
);
REVOKE ALL ON tezroq.attributes FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.attributes TO tezroq_api;
ALTER TABLE tezroq.attributes ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.attributes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.attributes USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);

CREATE TABLE tezroq.option_values (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 variant_id uuid NOT NULL,
 attribute_id uuid NOT NULL,
 value text NOT NULL CHECK (btrim(value)<>''),
 UNIQUE(organization_id,store_id,variant_id,attribute_id),
 FOREIGN KEY(organization_id,store_id,variant_id) REFERENCES tezroq.variants,
 FOREIGN KEY(organization_id,store_id,attribute_id) REFERENCES tezroq.attributes
);
REVOKE ALL ON tezroq.option_values FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.option_values TO tezroq_api;
ALTER TABLE tezroq.option_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.option_values FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.option_values USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);

CREATE TABLE tezroq.product_media (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 PRIMARY KEY(organization_id,store_id,id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 product_id uuid NOT NULL,
 media_id uuid NOT NULL,
 UNIQUE(organization_id,store_id,product_id,media_id),
 FOREIGN KEY(organization_id,store_id,product_id) REFERENCES tezroq.products,
 FOREIGN KEY(organization_id,store_id,media_id) REFERENCES tezroq.media
);
REVOKE ALL ON tezroq.product_media FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.product_media TO tezroq_api;
ALTER TABLE tezroq.product_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.product_media FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.product_media USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);
GRANT UPDATE(status) ON tezroq.products TO tezroq_api;
CREATE INDEX product_list ON tezroq.products(organization_id,store_id,created_at DESC,id DESC);
CREATE INDEX product_status ON tezroq.products(organization_id,store_id,status,created_at DESC,id DESC);

-- +goose Down
DROP TABLE tezroq.product_media;
DROP TABLE tezroq.option_values;
DROP TABLE tezroq.attributes;
DROP TABLE tezroq.variants;
DROP TABLE tezroq.products;
DROP TABLE tezroq.categories;
