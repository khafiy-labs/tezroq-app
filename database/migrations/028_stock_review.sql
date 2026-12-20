-- +goose Up
ALTER TABLE tezroq.orders ADD stock_review_at timestamptz;
COMMENT ON COLUMN tezroq.orders.stock_review_at IS 'Open operator task: check stock after a late payment, oldest first';
CREATE INDEX pending_stock_reviews ON tezroq.orders(organization_id,store_id,branch_id,stock_review_at,id)
 WHERE stock_review_at IS NOT NULL;
GRANT UPDATE(stock_review_at) ON tezroq.orders TO tezroq_api;

-- Let expiry take the same tenant-scoped row lock without worker access to order data.
-- +goose StatementBegin
CREATE FUNCTION tezroq.lock_reservation_order(uuid,uuid,uuid) RETURNS void
 LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 SELECT id FROM tezroq.orders
 WHERE organization_id=$1 AND store_id=$2 AND reservation_id=$3 FOR UPDATE
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.lock_reservation_order(uuid,uuid,uuid) FROM PUBLIC,tezroq_api;
GRANT EXECUTE ON FUNCTION tezroq.lock_reservation_order(uuid,uuid,uuid) TO tezroq_worker;

-- +goose Down
DROP FUNCTION tezroq.lock_reservation_order(uuid,uuid,uuid);
ALTER TABLE tezroq.orders DROP stock_review_at;
