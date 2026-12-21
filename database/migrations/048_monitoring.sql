-- +goose Up
CREATE VIEW tezroq.schema_version AS
 SELECT max(version_id) AS version FROM public.goose_db_version WHERE is_applied;

CREATE TABLE jobs.monitor (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 dispatched timestamptz,
 stock bigint,
 journal bigint
);
INSERT INTO jobs.monitor DEFAULT VALUES;
GRANT SELECT, UPDATE ON jobs.monitor TO tezroq_worker;
CREATE POLICY monitor_pending ON tezroq.outbox FOR SELECT TO tezroq_migrate USING (dispatched_at IS NULL);

-- River creates its tables after Goose on fresh databases.
-- +goose StatementBegin
CREATE FUNCTION tezroq.queue_counts(OUT queued bigint, OUT discarded bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 SELECT count(*) FILTER (WHERE state IN ('available','scheduled','retryable','pending')),
        count(*) FILTER (WHERE state='discarded') INTO queued,discarded FROM jobs.river_job;
END
$$;
-- +goose StatementEnd
CREATE VIEW tezroq.monitor AS
 SELECT dispatched,stock,journal,
 (SELECT min(created_at) FROM tezroq.outbox WHERE dispatched_at IS NULL) AS oldest
 FROM jobs.monitor;
GRANT SELECT ON tezroq.monitor,tezroq.schema_version TO tezroq_api;
REVOKE ALL ON FUNCTION tezroq.queue_counts FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tezroq.queue_counts TO tezroq_api;

-- +goose StatementBegin
CREATE FUNCTION tezroq.stock_alerts() RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
 AS $$
DECLARE s record; n bigint := 0;
 old_org text := current_setting('app.organization_id',true); old_store text := current_setting('app.store_id',true);
BEGIN
 FOR s IN SELECT organization_id,id FROM tezroq.stores LOOP
  PERFORM set_config('app.organization_id',s.organization_id::text,true),set_config('app.store_id',s.id::text,true);
  n := n + (SELECT count(*) FROM tezroq.stock_balances b LEFT JOIN
    (SELECT warehouse_id,variant_id,sum(hand_delta) AS hand,sum(reserved_delta) AS held
     FROM tezroq.stock_movements GROUP BY warehouse_id,variant_id) m USING(warehouse_id,variant_id)
    WHERE b.on_hand<>coalesce(m.hand,0) OR b.reserved<>coalesce(m.held,0));
 END LOOP;
 PERFORM set_config('app.organization_id',old_org,true),set_config('app.store_id',old_store,true);
 RETURN n;
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.stock_alerts FROM PUBLIC,tezroq_api;
GRANT EXECUTE ON FUNCTION tezroq.stock_alerts TO tezroq_worker;

-- +goose Down
DROP FUNCTION tezroq.stock_alerts(),tezroq.queue_counts();
DROP VIEW tezroq.monitor,tezroq.schema_version;
DROP POLICY monitor_pending ON tezroq.outbox;
DROP TABLE jobs.monitor;
