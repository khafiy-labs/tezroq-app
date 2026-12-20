-- +goose Up
CREATE TABLE tezroq.sales_exports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL, store_id uuid NOT NULL,
 requester uuid NOT NULL REFERENCES tezroq.users,
 business_day date NOT NULL,
 queued_at timestamptz NOT NULL DEFAULT now(),
 csv text,
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores
);
CREATE INDEX pending_exports ON tezroq.sales_exports(queued_at) WHERE csv IS NULL;
REVOKE ALL ON tezroq.sales_exports FROM tezroq_api,tezroq_worker;
GRANT SELECT, INSERT(organization_id,store_id,requester,business_day) ON tezroq.sales_exports TO tezroq_api;
ALTER TABLE tezroq.sales_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.sales_exports FORCE ROW LEVEL SECURITY;
CREATE POLICY own_export ON tezroq.sales_exports TO tezroq_api USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid AND
 requester=nullif(current_setting('app.actor_id',true),'')::uuid);
CREATE POLICY process_export ON tezroq.sales_exports TO tezroq_migrate USING (true);

-- +goose StatementBegin
CREATE FUNCTION tezroq.prepare_export() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
DECLARE job tezroq.sales_exports%ROWTYPE;
 totals jsonb;
 label text;
 old_org text := current_setting('app.organization_id',true);
 old_store text := current_setting('app.store_id',true);
BEGIN
 SELECT * INTO job FROM tezroq.sales_exports WHERE csv IS NULL
 ORDER BY queued_at LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM set_config('app.organization_id',job.organization_id::text,true),
         set_config('app.store_id',job.store_id::text,true);
 SELECT name INTO STRICT label FROM tezroq.stores
 WHERE organization_id=job.organization_id AND id=job.store_id;
 totals := tezroq.daily_report(job.organization_id,job.store_id,job.business_day);
 -- The store name is the only free text. Protect even whitespace-prefixed
 -- formulas with a leading apostrophe, and escape embedded CSV quotes.
 UPDATE tezroq.sales_exports SET csv =
 E'store,day,currency,sales_minor,receipts_minor,refunds_minor,expenses_minor\r\n' ||
 concat_ws(',', '"' || chr(39) || replace(label,'"','""') || '"',
 to_char(job.business_day,'YYYY-MM-DD'), totals->>'currency',
 (totals->>'sales_minor')::numeric,(totals->>'receipts_minor')::numeric,
 (totals->>'refunds_minor')::numeric,(totals->>'expenses_minor')::numeric) || E'\r\n'
 WHERE id=job.id;
 PERFORM set_config('app.organization_id',old_org,true),set_config('app.store_id',old_store,true);
 RETURN true;
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.prepare_export FROM PUBLIC,tezroq_api;
GRANT EXECUTE ON FUNCTION tezroq.prepare_export TO tezroq_worker;

-- +goose Down
DROP FUNCTION tezroq.prepare_export();
DROP TABLE tezroq.sales_exports;
