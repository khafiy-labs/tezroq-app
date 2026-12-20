-- +goose Up
CREATE TABLE tezroq.stock_balances (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 warehouse_id uuid NOT NULL,
 variant_id uuid NOT NULL,
 on_hand numeric(20,6) NOT NULL DEFAULT 0,
 reserved numeric(20,6) NOT NULL DEFAULT 0,
 CHECK (on_hand >= reserved AND reserved >= 0 AND on_hand <> 'NaN'),
 PRIMARY KEY (organization_id,store_id,warehouse_id,variant_id),
 FOREIGN KEY (organization_id,store_id,warehouse_id) REFERENCES tezroq.warehouses,
 FOREIGN KEY (organization_id,store_id,variant_id) REFERENCES tezroq.variants
);
COMMENT ON COLUMN tezroq.stock_balances.on_hand IS 'Physical units including reserved stock';
COMMENT ON COLUMN tezroq.stock_balances.reserved IS 'Physical units held for handover';

CREATE TABLE tezroq.stock_movements (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 warehouse_id uuid NOT NULL,
 variant_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL,
 request_key text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 128),
 request_hash bytea NOT NULL,
 kind text NOT NULL CHECK (kind IN ('receipt','issue','count','transfer','reserve','release','handover','return')),
 hand_delta numeric(20,6) NOT NULL,
 reserved_delta numeric(20,6) NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (organization_id,store_id,id),
 UNIQUE (organization_id,store_id,actor_id,kind,request_key,warehouse_id),
 FOREIGN KEY (organization_id,store_id,warehouse_id,variant_id) REFERENCES tezroq.stock_balances
);
COMMENT ON COLUMN tezroq.stock_movements.hand_delta IS 'Signed physical change, including the difference from a stock count';
COMMENT ON COLUMN tezroq.stock_movements.reserved_delta IS 'Signed change to held units';
CREATE INDEX stock_history ON tezroq.stock_movements(organization_id,store_id,created_at DESC,id DESC);
CREATE INDEX stock_reconcile ON tezroq.stock_movements(organization_id,store_id,warehouse_id,variant_id);

REVOKE ALL ON tezroq.stock_balances,tezroq.stock_movements FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.stock_balances,tezroq.stock_movements TO tezroq_api;
GRANT UPDATE(on_hand,reserved) ON tezroq.stock_balances TO tezroq_api;
ALTER TABLE tezroq.stock_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.stock_balances FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.stock_balances USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);
ALTER TABLE tezroq.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.stock_movements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.stock_movements USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);

-- +goose Down
DROP TABLE tezroq.stock_movements,tezroq.stock_balances;
