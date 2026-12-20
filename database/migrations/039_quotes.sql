-- +goose Up
-- Individual quotes (B18): requested → quoted → accepted → converted, or
-- rejected or expired. A new version supersedes the previous one. Accepting
-- the current version creates one order; the required advance confirms it
-- and opens one production task.
CREATE TABLE tezroq.quotes (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 warehouse_id uuid NOT NULL,
 contact text NOT NULL CHECK (contact <> ''),
 request text NOT NULL CHECK (request <> ''),
 status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','quoted','accepted','converted','rejected','expired')),
 version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
 order_id uuid,
 actor_id uuid NOT NULL REFERENCES tezroq.users,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (organization_id,store_id,id),
 UNIQUE (organization_id,store_id,order_id),
 FOREIGN KEY (organization_id,store_id,warehouse_id) REFERENCES tezroq.warehouses(organization_id,store_id,id),
 FOREIGN KEY (organization_id,store_id,order_id) REFERENCES tezroq.orders,
 CHECK ((order_id IS NULL) = (status IN ('requested','quoted','rejected','expired')))
);
CREATE TABLE tezroq.quote_versions (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 quote_id uuid NOT NULL,
 version integer NOT NULL CHECK (version > 0),
 total bigint NOT NULL CHECK (total > 0),
 currency text NOT NULL,
 advance_percent integer NOT NULL CHECK (advance_percent BETWEEN 0 AND 100),
 valid_until timestamptz NOT NULL,
 actor_id uuid NOT NULL REFERENCES tezroq.users,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (organization_id,store_id,quote_id,version),
 FOREIGN KEY (organization_id,store_id,quote_id) REFERENCES tezroq.quotes
);
CREATE TABLE tezroq.production_tasks (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 order_id uuid NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','active','review','ready')),
 version integer NOT NULL DEFAULT 1 CHECK (version > 0),
 reason text,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (organization_id,store_id,id),
 UNIQUE (organization_id,store_id,order_id),
 FOREIGN KEY (organization_id,store_id,order_id) REFERENCES tezroq.orders
);
ALTER TABLE tezroq.orders DROP CONSTRAINT orders_source_check,
 ADD CONSTRAINT orders_source_check CHECK (source IN ('manual','buyer','quote'));
REVOKE ALL ON tezroq.quotes,tezroq.quote_versions,tezroq.production_tasks FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.quotes,tezroq.quote_versions,tezroq.production_tasks TO tezroq_api;
GRANT UPDATE (status,version,order_id) ON tezroq.quotes TO tezroq_api;
GRANT UPDATE (status,version,reason,updated_at) ON tezroq.production_tasks TO tezroq_api;
ALTER TABLE tezroq.quotes ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.quote_versions ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.production_tasks ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.quotes USING (
 organization_id = nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id = nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY tenant ON tezroq.quote_versions USING (
 organization_id = nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id = nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY tenant ON tezroq.production_tasks USING (
 organization_id = nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id = nullif(current_setting('app.store_id',true),'')::uuid);
-- +goose Down
UPDATE tezroq.orders SET source='manual' WHERE source='quote';
ALTER TABLE tezroq.orders DROP CONSTRAINT orders_source_check,
 ADD CONSTRAINT orders_source_check CHECK (source IN ('manual','buyer'));
DROP TABLE tezroq.production_tasks, tezroq.quote_versions, tezroq.quotes;
