-- +goose Up
ALTER TABLE tezroq.variants ADD COLUMN price_minor bigint CHECK(price_minor >= 0);
COMMENT ON COLUMN tezroq.variants.price_minor IS 'Sale price in store currency minor units, NULL until priced';
CREATE POLICY storefront_lookup ON tezroq.stores FOR SELECT TO tezroq_api
 USING (slug=current_setting('app.shop_slug',true));
GRANT UPDATE(name,category_id,unit) ON tezroq.products TO tezroq_api;
GRANT UPDATE(name,parent_id) ON tezroq.categories TO tezroq_api;
GRANT UPDATE(name) ON tezroq.attributes TO tezroq_api;
GRANT UPDATE(sku,barcode,price_minor) ON tezroq.variants TO tezroq_api;
GRANT UPDATE(media_id) ON tezroq.product_media TO tezroq_api;
GRANT DELETE ON tezroq.products,tezroq.categories,tezroq.attributes,tezroq.variants,tezroq.product_media,tezroq.option_values TO tezroq_api;
-- +goose Down
REVOKE DELETE ON tezroq.products,tezroq.categories,tezroq.attributes,tezroq.variants,tezroq.product_media,tezroq.option_values FROM tezroq_api;
REVOKE UPDATE(media_id) ON tezroq.product_media FROM tezroq_api;
REVOKE UPDATE(sku,barcode) ON tezroq.variants FROM tezroq_api;
REVOKE UPDATE(name) ON tezroq.attributes FROM tezroq_api;
REVOKE UPDATE(name,parent_id) ON tezroq.categories FROM tezroq_api;
REVOKE UPDATE(name,category_id,unit) ON tezroq.products FROM tezroq_api;
DROP POLICY storefront_lookup ON tezroq.stores;
ALTER TABLE tezroq.variants DROP COLUMN price_minor;
