-- +goose Up
ALTER TABLE tezroq.stores ADD COLUMN product_limit bigint CHECK (product_limit >= 0),
    ADD COLUMN monthly_product_limit bigint CHECK (monthly_product_limit >= 0);
COMMENT ON COLUMN tezroq.stores.product_limit IS 'Maximum cumulative product creations, NULL for unlimited';
COMMENT ON COLUMN tezroq.stores.monthly_product_limit IS 'Additional store-local calendar month cap, NULL for unlimited';

CREATE TABLE tezroq.quota_usage (
    organization_id uuid NOT NULL,
    store_id uuid NOT NULL,
    month_start date NOT NULL CHECK (extract(day FROM month_start) = 1),
    products bigint NOT NULL CHECK (products > 0),
    PRIMARY KEY (organization_id, store_id, month_start),
    FOREIGN KEY (organization_id, store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.quota_usage.products IS 'Product creations committed in this business month';
REVOKE ALL ON tezroq.quota_usage FROM PUBLIC, tezroq_api, tezroq_worker;
GRANT SELECT, INSERT, UPDATE(products) ON tezroq.quota_usage TO tezroq_api;
ALTER TABLE tezroq.quota_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.quota_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.quota_usage USING (
    organization_id = nullif(current_setting('app.organization_id', true), '')::uuid
    AND store_id = nullif(current_setting('app.store_id', true), '')::uuid
);

-- +goose Down
DROP TABLE tezroq.quota_usage;
ALTER TABLE tezroq.stores DROP COLUMN monthly_product_limit, DROP COLUMN product_limit;
