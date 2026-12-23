-- +goose Up
ALTER TABLE tezroq.products
 ADD description text NOT NULL DEFAULT '',
 ADD characteristics jsonb NOT NULL DEFAULT '[]';
COMMENT ON COLUMN tezroq.products.description IS 'Text for buyers';
COMMENT ON COLUMN tezroq.products.characteristics IS 'Ordered list of {name, value} for buyers. The variant options are in tezroq.attributes';
ALTER TABLE tezroq.products
 ADD CONSTRAINT product_description CHECK (char_length(description) <= 5000) NOT VALID,
 ADD CONSTRAINT product_characteristics CHECK (CASE WHEN jsonb_typeof(characteristics)='array' THEN jsonb_array_length(characteristics) <= 30 ELSE false END) NOT VALID;
ALTER TABLE tezroq.products VALIDATE CONSTRAINT product_description;
ALTER TABLE tezroq.products VALIDATE CONSTRAINT product_characteristics;
GRANT UPDATE(description,characteristics) ON tezroq.products TO tezroq_api;

-- +goose Down
ALTER TABLE tezroq.products DROP description, DROP characteristics;
