-- +goose NO TRANSACTION
-- +goose Up
CREATE INDEX CONCURRENTLY warehouse_history ON tezroq.stock_movements(organization_id,store_id,warehouse_id,created_at,id);
CREATE INDEX CONCURRENTLY branch_orders ON tezroq.orders(organization_id,store_id,branch_id,id);
-- Allow filters on the journal to reach each underlying source.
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
-- +goose Down
CREATE OR REPLACE VIEW tezroq.journal_entries WITH (security_invoker=true) AS
WITH sales AS (
 SELECT organization_id,store_id,order_id,actor_id,created_at
 FROM tezroq.order_history WHERE status='completed' AND previous_status='ready'
), receipts AS (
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
DROP INDEX CONCURRENTLY tezroq.branch_orders;
DROP INDEX CONCURRENTLY tezroq.warehouse_history;
