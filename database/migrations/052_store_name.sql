-- +goose Up
-- The API may rename a store. The audit log keeps the old and the new name.
GRANT UPDATE (name) ON tezroq.stores TO tezroq_api;
CREATE OR REPLACE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.stores
    FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('name','slug','locale','time_zone','currency');

-- +goose Down
CREATE OR REPLACE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.stores
    FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('slug','locale','time_zone','currency');
REVOKE UPDATE (name) ON tezroq.stores FROM tezroq_api;
