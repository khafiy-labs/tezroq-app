-- +goose Up
-- Narrow tenant/date indexes for the report period and handover source.
CREATE INDEX report_inquiries_day ON tezroq.quotes(organization_id,store_id,created_at,id);
CREATE INDEX report_order_created_day ON tezroq.order_history(organization_id,store_id,created_at,order_id) WHERE version=1;
CREATE INDEX report_completed_day ON tezroq.order_history(organization_id,store_id,created_at,order_id) WHERE status='completed' AND previous_status='ready';
CREATE INDEX report_pickup_handover_day ON tezroq.pickup_fulfillments(organization_id,store_id,handed_at,order_id) WHERE handed_at IS NOT NULL;
-- One physical sale source, including legacy completed orders without pickup evidence.
CREATE VIEW tezroq.order_handovers WITH (security_invoker=true) AS
SELECT organization_id,store_id,order_id,handed_by AS actor_id,handed_at AS created_at
FROM tezroq.pickup_fulfillments WHERE handed_at IS NOT NULL
UNION ALL
SELECT h.organization_id,h.store_id,h.order_id,h.actor_id,h.created_at
FROM tezroq.order_history h WHERE h.status='completed' AND h.previous_status='ready'
AND NOT EXISTS(SELECT FROM tezroq.pickup_fulfillments p WHERE (p.organization_id,p.store_id,p.order_id)=(h.organization_id,h.store_id,h.order_id));
COMMENT ON VIEW tezroq.order_handovers IS 'Physical pickup or legacy completed handover; every order recognized at most once';
REVOKE ALL ON tezroq.order_handovers FROM PUBLIC,tezroq_worker,tezroq_api;
GRANT SELECT ON tezroq.order_handovers TO tezroq_api;

CREATE OR REPLACE VIEW tezroq.journal_entries WITH (security_invoker=true) AS
WITH sales AS NOT MATERIALIZED (
 SELECT organization_id,store_id,order_id,actor_id,created_at FROM tezroq.order_handovers
), receipts AS NOT MATERIALIZED (
 SELECT p.*,o.branch_id, s.created_at IS NULL OR p.created_at<=s.created_at AS prepaid
 FROM tezroq.payments p JOIN tezroq.orders o
 ON (o.organization_id,o.store_id,o.id)=(p.organization_id,p.store_id,p.order_id)
 LEFT JOIN sales s ON (s.organization_id,s.store_id,s.order_id)=(p.organization_id,p.store_id,p.order_id)
)
SELECT organization_id,store_id,branch_id,order_id,actor_id,created_at,
 'receipt'::text AS kind,id AS source_id,currency,amount_minor,method AS debit,
 CASE WHEN prepaid THEN 'advance' ELSE 'receivable' END AS credit FROM receipts
UNION ALL
SELECT s.organization_id,s.store_id,o.branch_id,s.order_id,s.actor_id,s.created_at,
 'handover',s.order_id,o.currency,line.amount,line.account,'sales'
FROM sales s JOIN tezroq.orders o
 ON (o.organization_id,o.store_id,o.id)=(s.organization_id,s.store_id,s.order_id)
CROSS JOIN LATERAL (
 SELECT coalesce(sum(p.amount_minor-coalesce(refunded.amount,0)),0)::bigint AS paid
 FROM receipts p
 LEFT JOIN LATERAL (
  SELECT sum(CASE WHEN d.kind='refund' THEN d.amount_minor ELSE -d.amount_minor END) AS amount
  FROM tezroq.disbursements d
  WHERE (d.organization_id,d.store_id,d.payment_id)=(p.organization_id,p.store_id,p.id)
    AND d.created_at<=s.created_at AND d.account='advance'
 ) refunded ON true
 WHERE (p.organization_id,p.store_id,p.order_id)=(s.organization_id,s.store_id,s.order_id) AND prepaid
) a
CROSS JOIN LATERAL (VALUES ('advance',least(o.total,greatest(0,a.paid))),('receivable',o.total-least(o.total,greatest(0,a.paid)))) line(account,amount)
WHERE line.amount>0
UNION ALL
SELECT d.organization_id,d.store_id,d.branch_id,p.order_id,d.actor_id,d.created_at,
 d.kind,d.id,d.currency,d.amount_minor,
 CASE WHEN d.kind='reversal' THEN d.register ELSE d.account END,
 CASE WHEN d.kind='reversal' THEN d.account ELSE d.register END
FROM tezroq.disbursements d LEFT JOIN tezroq.payments p
 ON (p.organization_id,p.store_id,p.id)=(d.organization_id,d.store_id,d.payment_id);

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.daily_report(org uuid, shop uuid, business_day date, after_id text DEFAULT '')
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER AS $$
WITH bounds AS (
 SELECT currency, business_day::timestamp AT TIME ZONE time_zone AS lo,
 (business_day+1)::timestamp AT TIME ZONE time_zone AS hi
 FROM tezroq.stores WHERE organization_id=org AND id=shop
), reported_handovers AS (
 -- Reconcile the ledger against the raw independent business facts. A
 -- corrupted legacy transition (missing previous_status) must still warn.
 SELECT organization_id,store_id,order_id,handed_at AS created_at FROM tezroq.pickup_fulfillments
 WHERE handed_at IS NOT NULL
 UNION ALL
 SELECT h.organization_id,h.store_id,h.order_id,h.created_at FROM tezroq.order_history h
 WHERE h.status='completed' AND NOT EXISTS(SELECT FROM tezroq.pickup_fulfillments p WHERE (p.organization_id,p.store_id,p.order_id)=(h.organization_id,h.store_id,h.order_id))
), sales AS (
 SELECT o.id,o.total,c.customer_id, i.cost,i.incomplete
 FROM tezroq.orders o JOIN reported_handovers h
 ON (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id)
 LEFT JOIN tezroq.customer_orders c ON (c.organization_id,c.store_id,c.order_id)=(o.organization_id,o.store_id,o.id)
 CROSS JOIN LATERAL (
 SELECT sum(round(cost_minor*quantity)) cost, count(*)=0 OR bool_or(cost_minor IS NULL) incomplete
 FROM tezroq.order_items WHERE organization_id=org AND store_id=shop AND order_id=o.id
 ) i CROSS JOIN bounds b
 WHERE o.organization_id=org AND o.store_id=shop AND o.currency=b.currency
 AND h.created_at>=lo AND h.created_at<hi
), created_orders AS (
 SELECT o.total FROM tezroq.orders o JOIN tezroq.order_history h
 ON (h.organization_id,h.store_id,h.order_id,h.version)=(o.organization_id,o.store_id,o.id,1)
 CROSS JOIN bounds b WHERE o.organization_id=org AND o.store_id=shop AND o.currency=b.currency AND h.created_at>=lo AND h.created_at<hi
), completed_orders AS (
 SELECT count(*) n FROM tezroq.orders o JOIN tezroq.order_history h
 ON (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id)
 CROSS JOIN bounds b WHERE o.organization_id=org AND o.store_id=shop AND o.currency=b.currency AND h.status='completed' AND h.previous_status='ready' AND h.created_at>=lo AND h.created_at<hi
), inquiries AS (
 SELECT count(*) n FROM tezroq.quotes q CROSS JOIN bounds b WHERE q.organization_id=org AND q.store_id=shop AND q.created_at>=lo AND q.created_at<hi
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
 'inquiries',(SELECT n FROM inquiries),
 'orders',(SELECT count(*) FROM created_orders),
 'order_value_minor',(SELECT coalesce(sum(total),0)::text FROM created_orders),
 'completed_orders',(SELECT n FROM completed_orders),
 'payment_count',count(*) FILTER(WHERE kind='receipt'),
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

-- +goose Down
-- An old accounting view moves physical sales to order completion. Never
-- rewrite the recognition date of a recorded physical handover by rollback.
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.pickup_fulfillments IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.pickup_fulfillments NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.pickup_fulfillments WHERE handed_at IS NOT NULL) THEN
  RAISE EXCEPTION 'physical handover accounting exists; roll forward';
 END IF;
 ALTER TABLE tezroq.pickup_fulfillments FORCE ROW LEVEL SECURITY;
END $$;
-- +goose StatementEnd
CREATE OR REPLACE VIEW tezroq.journal_entries WITH (security_invoker=true) AS
WITH sales AS NOT MATERIALIZED (
 SELECT organization_id,store_id,order_id,actor_id,created_at
 FROM tezroq.order_history WHERE status='completed' AND previous_status='ready'
), receipts AS NOT MATERIALIZED (
 SELECT p.*,o.branch_id, s.created_at IS NULL OR p.created_at<=s.created_at AS prepaid
 FROM tezroq.payments p JOIN tezroq.orders o
 ON (o.organization_id,o.store_id,o.id)=(p.organization_id,p.store_id,p.order_id)
 LEFT JOIN sales s ON (s.organization_id,s.store_id,s.order_id)=(p.organization_id,p.store_id,p.order_id)
)
SELECT organization_id,store_id,branch_id,order_id,actor_id,created_at,
 'receipt'::text AS kind,id AS source_id,currency,amount_minor,method AS debit,
 CASE WHEN prepaid THEN 'advance' ELSE 'receivable' END AS credit FROM receipts
UNION ALL
SELECT s.organization_id,s.store_id,o.branch_id,s.order_id,s.actor_id,s.created_at,
 'handover',s.order_id,o.currency,line.amount,line.account,'sales'
FROM sales s JOIN tezroq.orders o
 ON (o.organization_id,o.store_id,o.id)=(s.organization_id,s.store_id,s.order_id)
CROSS JOIN LATERAL (
 SELECT coalesce(sum(p.amount_minor-coalesce(refunded.amount,0)),0)::bigint AS paid
 FROM receipts p
 LEFT JOIN LATERAL (
  SELECT sum(CASE WHEN d.kind='refund' THEN d.amount_minor ELSE -d.amount_minor END) AS amount
  FROM tezroq.disbursements d
  WHERE (d.organization_id,d.store_id,d.payment_id)=(p.organization_id,p.store_id,p.id)
    AND d.created_at<=s.created_at AND d.account='advance'
 ) refunded ON true
 WHERE (p.organization_id,p.store_id,p.order_id)=(s.organization_id,s.store_id,s.order_id) AND prepaid
) a
CROSS JOIN LATERAL (VALUES ('advance',a.paid),('receivable',o.total-a.paid)) line(account,amount)
WHERE line.amount>0
UNION ALL
SELECT d.organization_id,d.store_id,d.branch_id,p.order_id,d.actor_id,d.created_at,
 d.kind,d.id,d.currency,d.amount_minor,
 CASE WHEN d.kind='reversal' THEN d.register ELSE d.account END,
 CASE WHEN d.kind='reversal' THEN d.account ELSE d.register END
FROM tezroq.disbursements d LEFT JOIN tezroq.payments p
 ON (p.organization_id,p.store_id,p.id)=(d.organization_id,d.store_id,d.payment_id);

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.daily_report(org uuid, shop uuid, business_day date, after_id text DEFAULT '')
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
DROP VIEW tezroq.order_handovers;
DROP INDEX tezroq.report_pickup_handover_day,tezroq.report_completed_day,tezroq.report_order_created_day,tezroq.report_inquiries_day;
