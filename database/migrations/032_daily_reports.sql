-- +goose Up
-- +goose StatementBegin
CREATE FUNCTION tezroq.daily_report(org uuid, shop uuid, business_day date, after_id text DEFAULT '')
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER AS $$
WITH bounds AS (
 SELECT currency, business_day::timestamp AT TIME ZONE time_zone AS lo,
 (business_day+1)::timestamp AT TIME ZONE time_zone AS hi
 FROM tezroq.stores WHERE organization_id=org AND id=shop
), sales AS (
 SELECT o.id,o.total,c.customer_id, i.cost,i.incomplete
 FROM tezroq.orders o JOIN tezroq.order_history h
 ON (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id)
 LEFT JOIN tezroq.customer_orders c ON (c.organization_id,c.store_id,c.order_id)=(o.organization_id,o.store_id,o.id)
 CROSS JOIN LATERAL (
 SELECT sum(round(cost_minor*quantity)) cost, count(*)=0 OR bool_or(cost_minor IS NULL) incomplete
 FROM tezroq.order_items WHERE organization_id=org AND store_id=shop AND order_id=o.id
 ) i CROSS JOIN bounds b
 WHERE o.organization_id=org AND o.store_id=shop AND o.currency=b.currency
 AND h.status='completed' AND h.created_at>=lo AND h.created_at<hi
), facts AS (
 SELECT 'handover' kind,id source_id,total amount FROM sales
 UNION ALL SELECT 'receipt',p.id,p.amount_minor FROM tezroq.payments p CROSS JOIN bounds b
 WHERE p.organization_id=org AND p.store_id=shop AND p.currency=b.currency AND p.created_at>=lo AND p.created_at<hi
 UNION ALL SELECT CASE WHEN d.account='expense' THEN 'expense' ELSE 'refund' END,d.id,
 CASE WHEN d.kind='reversal' THEN -d.amount_minor ELSE d.amount_minor END
 FROM tezroq.disbursements d CROSS JOIN bounds b
 WHERE d.organization_id=org AND d.store_id=shop AND d.currency=b.currency AND d.created_at>=lo AND d.created_at<hi
), ledger AS (
 SELECT CASE WHEN j.kind='reversal' THEN CASE WHEN credit='expense' THEN 'expense' ELSE 'refund' END ELSE j.kind END kind,
 source_id,sum(CASE WHEN j.kind='reversal' THEN -amount_minor ELSE amount_minor END) amount
 FROM tezroq.journal_entries j CROSS JOIN bounds b
 WHERE j.organization_id=org AND j.store_id=shop AND j.currency=b.currency AND j.created_at>=lo AND j.created_at<hi
 GROUP BY 1,2
), buyers AS (
 SELECT customer_id::text id,count(*) orders,sum(total)::text sales_minor FROM sales
 WHERE customer_id::text>after_id GROUP BY customer_id ORDER BY 1 LIMIT 26
)
SELECT jsonb_build_object('day',business_day,'currency',(SELECT currency FROM bounds),
 'sales_minor',coalesce(sum(amount) FILTER(WHERE kind='handover'),0)::text,
 'receipts_minor',coalesce(sum(amount) FILTER(WHERE kind='receipt'),0)::text,
 'refunds_minor',coalesce(sum(amount) FILTER(WHERE kind='refund'),0)::text,
 'expenses_minor',coalesce(sum(amount) FILTER(WHERE kind='expense'),0)::text,
 'cost_minor',(SELECT coalesce(sum(cost),0)::text FROM sales),
 'cost_incomplete',EXISTS(SELECT FROM sales WHERE incomplete),
 'customers',coalesce((SELECT jsonb_agg(x ORDER BY id) FROM (SELECT * FROM buyers ORDER BY id LIMIT 25) x),'[]'),
 'next_cursor',CASE WHEN (SELECT count(*) FROM buyers)>25 THEN (SELECT id FROM buyers ORDER BY id OFFSET 24 LIMIT 1) END,
 'journal_warning',EXISTS(SELECT FROM facts f FULL JOIN ledger l USING(kind,source_id)
 WHERE coalesce(f.amount,0)<>coalesce(l.amount,0))) FROM facts
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.daily_report FROM PUBLIC,tezroq_worker;

-- Only the definer can enumerate stores. Return identifiers for alerts, no amounts.
CREATE POLICY report_schedule ON tezroq.stores FOR SELECT TO tezroq_migrate USING (true);
-- +goose StatementBegin
CREATE FUNCTION tezroq.report_alerts() RETURNS TABLE(shop_id uuid, day_checked date)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp
AS $$
DECLARE s record;
 old_org text := current_setting('app.organization_id',true);
 old_shop text := current_setting('app.store_id',true);
BEGIN
 FOR s IN SELECT organization_id,id,time_zone FROM tezroq.stores LOOP
  PERFORM set_config('app.organization_id',s.organization_id::text,true),set_config('app.store_id',s.id::text,true);
  shop_id := s.id;
  day_checked := (now() AT TIME ZONE s.time_zone)::date-1;
  IF (tezroq.daily_report(s.organization_id,s.id,day_checked)->>'journal_warning')::boolean THEN
   RETURN NEXT;
  END IF;
 END LOOP;
 PERFORM set_config('app.organization_id',old_org,true),set_config('app.store_id',old_shop,true);
END
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.report_alerts FROM PUBLIC,tezroq_api;

-- +goose Down
DROP FUNCTION tezroq.report_alerts();
DROP POLICY report_schedule ON tezroq.stores;
DROP FUNCTION tezroq.daily_report;
