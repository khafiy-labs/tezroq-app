-- +goose Up
-- An internal courier task is separate from the customer order and payment.
-- All mutations run under the parent order lock and append order history.
CREATE TABLE tezroq.courier_fulfillments (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, order_id uuid NOT NULL,
 assignee uuid NOT NULL REFERENCES tezroq.users,
 status text NOT NULL CHECK(status IN ('assigned','on_road','delivered','failed','returning','returned','cancelled')),
 cash_authorized boolean NOT NULL DEFAULT false,
 handed_at timestamptz, delivered_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(organization_id,store_id,order_id),
 FOREIGN KEY(organization_id,store_id,order_id) REFERENCES tezroq.orders,
 CHECK((handed_at IS NULL)=(status IN ('assigned','cancelled'))),
 CHECK((delivered_at IS NOT NULL)=(status='delivered'))
);
CREATE TABLE tezroq.courier_cash (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, order_id uuid NOT NULL,
 payment_id uuid NOT NULL, courier_id uuid NOT NULL REFERENCES tezroq.users,
 collected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 settled_at timestamptz, settled_by uuid REFERENCES tezroq.users,
 PRIMARY KEY(organization_id,store_id,payment_id),
 FOREIGN KEY(organization_id,store_id,order_id) REFERENCES tezroq.courier_fulfillments,
 FOREIGN KEY(organization_id,store_id,payment_id) REFERENCES tezroq.payments,
 CHECK((settled_at IS NULL)=(settled_by IS NULL))
);
COMMENT ON TABLE tezroq.courier_cash IS 'Custody of an existing customer receipt; settlement is not a second receipt';
REVOKE ALL ON tezroq.courier_fulfillments,tezroq.courier_cash FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE(assignee,status,cash_authorized,handed_at,delivered_at,updated_at) ON tezroq.courier_fulfillments TO tezroq_api;
GRANT SELECT,INSERT,UPDATE(settled_at,settled_by) ON tezroq.courier_cash TO tezroq_api;
ALTER TABLE tezroq.courier_fulfillments ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.courier_cash ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.courier_fulfillments USING(organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY tenant ON tezroq.courier_cash USING(organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY settle_once ON tezroq.courier_cash AS RESTRICTIVE FOR UPDATE USING(settled_at IS NULL) WITH CHECK(settled_at IS NOT NULL);
CREATE OR REPLACE VIEW tezroq.order_handovers WITH (security_invoker=true) AS
SELECT organization_id,store_id,order_id,handed_by AS actor_id,handed_at AS created_at
FROM tezroq.pickup_fulfillments WHERE handed_at IS NOT NULL
UNION ALL
SELECT f.organization_id,f.store_id,f.order_id,h.actor_id,f.delivered_at AS created_at FROM tezroq.courier_fulfillments f JOIN LATERAL (SELECT x.actor_id FROM tezroq.order_history x WHERE (x.organization_id,x.store_id,x.order_id)=(f.organization_id,f.store_id,f.order_id) AND x.reason LIKE 'courier/deliver:%' ORDER BY x.version DESC LIMIT 1) h ON true WHERE f.delivered_at IS NOT NULL
UNION ALL
SELECT h.organization_id,h.store_id,h.order_id,h.actor_id,h.created_at
FROM tezroq.order_history h WHERE h.status='completed' AND h.previous_status='ready'
AND NOT EXISTS(SELECT FROM tezroq.pickup_fulfillments p WHERE (p.organization_id,p.store_id,p.order_id)=(h.organization_id,h.store_id,h.order_id))
AND NOT EXISTS(SELECT FROM tezroq.courier_fulfillments f WHERE (f.organization_id,f.store_id,f.order_id)=(h.organization_id,h.store_id,h.order_id));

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
 SELECT organization_id,store_id,order_id,delivered_at AS created_at FROM tezroq.courier_fulfillments WHERE delivered_at IS NOT NULL
 UNION ALL
 SELECT h.organization_id,h.store_id,h.order_id,h.created_at FROM tezroq.order_history h
 WHERE h.status='completed' AND NOT EXISTS(SELECT FROM tezroq.pickup_fulfillments p WHERE (p.organization_id,p.store_id,p.order_id)=(h.organization_id,h.store_id,h.order_id))
 AND NOT EXISTS(SELECT FROM tezroq.courier_fulfillments f WHERE (f.organization_id,f.store_id,f.order_id)=(h.organization_id,h.store_id,h.order_id))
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
CREATE OR REPLACE VIEW tezroq.order_handovers WITH (security_invoker=true) AS
SELECT organization_id,store_id,order_id,handed_by AS actor_id,handed_at AS created_at
FROM tezroq.pickup_fulfillments WHERE handed_at IS NOT NULL
UNION ALL
SELECT h.organization_id,h.store_id,h.order_id,h.actor_id,h.created_at
FROM tezroq.order_history h WHERE h.status='completed' AND h.previous_status='ready'
AND NOT EXISTS(SELECT FROM tezroq.pickup_fulfillments p WHERE (p.organization_id,p.store_id,p.order_id)=(h.organization_id,h.store_id,h.order_id));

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
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.courier_cash,tezroq.courier_fulfillments IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.courier_cash NO FORCE ROW LEVEL SECURITY;
 ALTER TABLE tezroq.courier_fulfillments NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.courier_fulfillments) OR EXISTS(SELECT FROM tezroq.courier_cash) THEN RAISE EXCEPTION 'courier evidence exists; roll forward'; END IF;
 DROP TABLE tezroq.courier_cash,tezroq.courier_fulfillments;
END $$;
-- +goose StatementEnd
