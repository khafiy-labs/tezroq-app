-- +goose Up
-- Immutable disbursements. Source identifies the business operation, reverse_id
-- links a compensating movement to its original. All amounts are minor units.
CREATE TABLE tezroq.disbursements (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, branch_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 actor_id uuid NOT NULL REFERENCES tezroq.users,
 kind text NOT NULL CHECK(kind IN ('refund','expense','reversal')),
 source text NOT NULL CHECK(length(source) BETWEEN 1 AND 128),
 reason text NOT NULL CHECK(btrim(reason)<>''),
 payment_id uuid, reverse_id uuid,
 currency text NOT NULL CHECK(currency<>''),
 register text NOT NULL CHECK(register IN ('cash','bank','fake')),
 amount_minor bigint NOT NULL CHECK(amount_minor>0),
 account text NOT NULL CHECK(account IN ('returns','advance','expense')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(organization_id,store_id,id),
 UNIQUE(organization_id,store_id,kind,source),
 UNIQUE(organization_id,store_id,reverse_id),
 FOREIGN KEY(organization_id,store_id,branch_id) REFERENCES tezroq.branches,
 FOREIGN KEY(organization_id,store_id,payment_id) REFERENCES tezroq.payments,
 FOREIGN KEY(organization_id,store_id,reverse_id) REFERENCES tezroq.disbursements,
 CHECK((kind='reversal')=(reverse_id IS NOT NULL)),
 CHECK((account='expense')=(payment_id IS NULL)),
 CHECK(kind='reversal' OR (kind='expense')=(account='expense'))
);
CREATE INDEX recent_disbursements ON tezroq.disbursements(organization_id,store_id,created_at DESC,id DESC);
CREATE INDEX refunded_payment ON tezroq.disbursements(organization_id,store_id,payment_id);
REVOKE ALL ON tezroq.disbursements FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.disbursements TO tezroq_api;
ALTER TABLE tezroq.disbursements ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.disbursements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.disbursements USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);

-- Project immutable sources under caller RLS. Each row generates an equal
-- debit and credit in the same currency. Only handover recognizes revenue.
CREATE VIEW tezroq.journal_entries WITH (security_invoker=true) AS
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

CREATE VIEW tezroq.journal_lines WITH (security_invoker=true) AS
SELECT organization_id,store_id,branch_id,order_id,actor_id,created_at,kind,source_id,currency,
 l.account,l.debit_minor,l.credit_minor FROM tezroq.journal_entries
CROSS JOIN LATERAL (VALUES (debit,amount_minor,0::bigint),(credit,0::bigint,amount_minor)) l(account,debit_minor,credit_minor);
REVOKE ALL ON tezroq.journal_entries,tezroq.journal_lines FROM PUBLIC,tezroq_worker,tezroq_api;
GRANT SELECT ON tezroq.journal_entries,tezroq.journal_lines TO tezroq_api;
-- +goose Down
DROP VIEW tezroq.journal_lines,tezroq.journal_entries;
DROP TABLE tezroq.disbursements;
