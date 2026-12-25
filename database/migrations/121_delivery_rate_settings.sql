-- +goose Up
-- The API can update only the rate field; tenant RLS still applies.
GRANT UPDATE (delivery_rates) ON tezroq.stores TO tezroq_api;
CREATE OR REPLACE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.stores
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('name','slug','locale','time_zone','currency',
 'product_limit','monthly_product_limit','suspended_at','suspended_reason','delivery_rates');

-- +goose Down
REVOKE UPDATE (delivery_rates) ON tezroq.stores FROM tezroq_api;
CREATE OR REPLACE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.stores
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('name','slug','locale','time_zone','currency',
 'product_limit','monthly_product_limit','suspended_at','suspended_reason');
