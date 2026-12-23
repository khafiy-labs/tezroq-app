-- +goose Up
-- Daily totals for platform admins. The worker copies them from daily_report,
-- so the platform and the store always show the same amounts.
CREATE TABLE tezroq.store_days (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 day date NOT NULL,
 currency text NOT NULL,
 sales_minor bigint NOT NULL,
 receipts_minor bigint NOT NULL,
 refunds_minor bigint NOT NULL,
 orders bigint NOT NULL,
 PRIMARY KEY (organization_id,store_id,day,currency),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON TABLE tezroq.store_days IS 'A day without orders and money has no row';
COMMENT ON COLUMN tezroq.store_days.day IS 'Business day in the time zone of the store';
COMMENT ON COLUMN tezroq.store_days.orders IS 'Orders created on this day, with any status';
CREATE TABLE tezroq.store_facts (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 products bigint NOT NULL,
 last_order_at timestamptz,
 PRIMARY KEY (organization_id,store_id),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON COLUMN tezroq.store_facts.products IS 'Existing products except archived ones';
REVOKE ALL ON tezroq.store_days,tezroq.store_facts FROM PUBLIC,tezroq_api,tezroq_worker;
ALTER TABLE tezroq.store_days ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.store_facts ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY definer ON tezroq.store_days TO tezroq_migrate USING (true);
CREATE POLICY definer ON tezroq.store_facts TO tezroq_migrate USING (true);

ALTER TABLE jobs.monitor ADD COLUMN stats timestamptz;
COMMENT ON COLUMN jobs.monitor.stats IS 'Start of the last complete pass over the stores. NULL before the first one';

-- The stores and how many days back the next pass must go.
CREATE FUNCTION tezroq.stats_stores() RETURNS TABLE(org uuid, shop uuid, days integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.organization_id,s.id,
 coalesce(least(90,2+ceil(extract(epoch FROM now()-m.stats)/86400))::integer,90)
 FROM tezroq.stores s CROSS JOIN jobs.monitor m ORDER BY s.id
$$;

-- +goose StatementBegin
CREATE FUNCTION tezroq.refresh_store_day(org uuid, shop uuid, back integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 old_org text := coalesce(current_setting('app.organization_id',true),'');
 old_store text := coalesce(current_setting('app.store_id',true),'');
 zone text; money text; d date; r jsonb; n bigint;
BEGIN
 PERFORM set_config('app.organization_id',org::text,true),set_config('app.store_id',shop::text,true);
 SELECT time_zone,currency INTO STRICT zone,money FROM tezroq.stores WHERE organization_id=org AND id=shop;
 d := (now() AT TIME ZONE zone)::date-back;
 r := tezroq.daily_report(org,shop,d);
 SELECT count(*) INTO n FROM tezroq.order_history h JOIN tezroq.orders o
 ON (o.organization_id,o.store_id,o.id)=(h.organization_id,h.store_id,h.order_id)
 WHERE h.organization_id=org AND h.store_id=shop AND h.version=1 AND o.currency=money
 AND h.created_at>=d::timestamp AT TIME ZONE zone AND h.created_at<(d+1)::timestamp AT TIME ZONE zone;
 IF n=0 AND (r->>'sales_minor')::bigint=0 AND (r->>'receipts_minor')::bigint=0 AND (r->>'refunds_minor')::bigint=0 THEN
  DELETE FROM tezroq.store_days WHERE organization_id=org AND store_id=shop AND day=d AND currency=money;
 ELSE
  INSERT INTO tezroq.store_days AS x VALUES (org,shop,d,money,
   (r->>'sales_minor')::bigint,(r->>'receipts_minor')::bigint,(r->>'refunds_minor')::bigint,n)
  ON CONFLICT (organization_id,store_id,day,currency) DO UPDATE SET sales_minor=excluded.sales_minor,
   receipts_minor=excluded.receipts_minor,refunds_minor=excluded.refunds_minor,orders=excluded.orders;
 END IF;
 IF back=0 THEN
  INSERT INTO tezroq.store_facts AS f VALUES (org,shop,
   (SELECT count(*) FROM tezroq.products WHERE organization_id=org AND store_id=shop AND status<>'archived'),
   (SELECT max(created_at) FROM tezroq.order_history WHERE organization_id=org AND store_id=shop AND version=1))
  ON CONFLICT (organization_id,store_id) DO UPDATE SET products=excluded.products,last_order_at=excluded.last_order_at;
 END IF;
 PERFORM set_config('app.organization_id',old_org,true),set_config('app.store_id',old_store,true);
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.stats_stores,tezroq.refresh_store_day FROM PUBLIC,tezroq_api;
GRANT EXECUTE ON FUNCTION tezroq.stats_stores,tezroq.refresh_store_day TO tezroq_worker;

-- +goose Down
DROP FUNCTION tezroq.refresh_store_day,tezroq.stats_stores;
ALTER TABLE jobs.monitor DROP COLUMN stats;
DROP TABLE tezroq.store_facts,tezroq.store_days;
