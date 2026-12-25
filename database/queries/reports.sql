-- The daily aggregates and their rows come from one statement, so that the graph
-- matches the cards of today and yesterday.
-- name: GetDashboard :many
WITH journal AS (
 SELECT kind,source_id,order_id,amount_minor,(created_at AT TIME ZONE @time_zone::text)::date AS day
 FROM tezroq.journal_entries WHERE organization_id= @organization_id::uuid AND store_id= @store_id::uuid AND currency= @currency::text AND @finance::bool
), dates AS (SELECT (now() AT TIME ZONE @time_zone::text)::date AS today),
calendar AS (
 SELECT today-n AS day,n AS age FROM dates CROSS JOIN generate_series(0,59) AS g(n)
 WHERE @orders::bool OR @finance::bool
), history_money AS (
 SELECT day,sum(amount_minor) FILTER (WHERE kind='handover') AS sales,
 sum(amount_minor) FILTER (WHERE kind='receipt') AS receipts,
 count(*) FILTER(WHERE kind='receipt') AS payment_count,
 sum(CASE WHEN kind='refund' THEN -amount_minor ELSE amount_minor END) FILTER(WHERE kind IN ('receipt','refund','reversal') AND order_id IS NOT NULL) AS net_receipts
 FROM journal CROSS JOIN dates WHERE kind IN ('handover','receipt','refund','reversal') AND day BETWEEN today-59 AND today GROUP BY day
), history_orders AS (
 SELECT (h.created_at AT TIME ZONE @time_zone::text)::date AS day,count(*) AS orders,sum(o.total) AS order_value
 FROM tezroq.order_history h JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.id)=(h.organization_id,h.store_id,h.order_id) CROSS JOIN dates
 WHERE h.organization_id= @organization_id::uuid AND h.store_id= @store_id::uuid AND @orders::bool AND h.version=1 AND o.currency= @currency::text
 AND h.created_at >= ((today-59)::timestamp AT TIME ZONE @time_zone::text)
 AND h.created_at < ((today+1)::timestamp AT TIME ZONE @time_zone::text) GROUP BY 1
), history_inquiries AS (
 SELECT (made AT TIME ZONE @time_zone::text)::date AS day,count(*) AS inquiries FROM (
 SELECT q.created_at AS made FROM tezroq.quotes q WHERE q.organization_id= @organization_id::uuid AND q.store_id= @store_id::uuid AND @orders::bool AND (q.inquiry_id IS NULL OR NOT EXISTS(SELECT FROM tezroq.chat_messages m WHERE (m.organization_id,m.store_id,m.id)=(q.organization_id,q.store_id,q.inquiry_id) AND m.inquiry_key IS NOT NULL))
 UNION ALL SELECT created_at FROM tezroq.chat_messages WHERE organization_id= @organization_id::uuid AND store_id= @store_id::uuid AND inquiry_key IS NOT NULL AND @orders::bool
 ) actual CROSS JOIN dates WHERE made>=((today-59)::timestamp AT TIME ZONE @time_zone::text) AND made<((today+1)::timestamp AT TIME ZONE @time_zone::text) GROUP BY 1
), items AS (
 SELECT o.id,o.status,greatest(0,o.total-coalesce((SELECT sum(r.amount_minor) FROM tezroq.order_returns r WHERE (r.organization_id,r.store_id,r.order_id)=(o.organization_id,o.store_id,o.id)),0)) AS total FROM tezroq.orders o WHERE organization_id= @organization_id::uuid AND store_id= @store_id::uuid AND @orders::bool AND currency= @currency::text AND status NOT IN ('completed','cancelled')
), balances AS (
 SELECT order_id,sum(CASE WHEN kind='refund' THEN -amount_minor ELSE amount_minor END) paid
 FROM journal WHERE kind IN ('receipt','refund','reversal') GROUP BY order_id
), facts AS (
SELECT kind,source_id::text AS id,sum(amount_minor)::text AS value,today-day AS day,order_id,NULL::uuid AS warehouse_id,NULL::uuid AS variant_id FROM journal CROSS JOIN dates
 WHERE kind IN ('handover','receipt') AND day BETWEEN today-1 AND today GROUP BY kind,source_id,order_id,today,day
UNION ALL SELECT 'new',h.order_id::text,'1',today-(h.created_at AT TIME ZONE @time_zone::text)::date,h.order_id,NULL,NULL FROM tezroq.order_history h
 JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.id)=(h.organization_id,h.store_id,h.order_id) CROSS JOIN dates
 WHERE h.organization_id= @organization_id::uuid AND h.store_id= @store_id::uuid AND @orders::bool AND h.version=1 AND o.currency= @currency::text AND (h.created_at AT TIME ZONE @time_zone::text)::date BETWEEN today-1 AND today
UNION ALL SELECT 'tasks',id::text,status,0,id,NULL,NULL FROM items WHERE status IN ('pending','ready')
UNION ALL SELECT 'review',o.id::text,o.status,0,o.id,NULL,NULL
 FROM tezroq.orders o LEFT JOIN balances b ON b.order_id=o.id
 WHERE o.organization_id= @organization_id::uuid AND o.store_id= @store_id::uuid AND @orders::bool AND @finance::bool AND o.currency= @currency::text
 AND (o.stock_review_at IS NOT NULL OR coalesce(b.paid,0)>CASE WHEN o.status='cancelled' THEN 0 ELSE greatest(0,o.total-coalesce((SELECT sum(r.amount_minor) FROM tezroq.order_returns r WHERE (r.organization_id,r.store_id,r.order_id)=(o.organization_id,o.store_id,o.id)),0)) END)
UNION ALL SELECT 'due',id::text,(total-coalesce(paid,0))::text,0,id,NULL,NULL FROM items LEFT JOIN balances ON order_id=id WHERE @finance::bool AND total>coalesce(paid,0)
UNION ALL SELECT 'low',warehouse_id::text||' / '||variant_id::text,(on_hand-reserved)::text,0,NULL,warehouse_id,variant_id FROM tezroq.stock_balances
 WHERE organization_id= @organization_id::uuid AND store_id= @store_id::uuid AND @stock::bool AND on_hand-reserved<=1
UNION ALL SELECT 'trend',c.day::text,jsonb_strip_nulls(jsonb_build_object(
 'day',c.day::text,
 'sales_minor',CASE WHEN @finance::bool THEN coalesce(m.sales,0)::text END,
 'receipts_minor',CASE WHEN @finance::bool THEN coalesce(m.receipts,0)::text END,
 'orders',CASE WHEN @orders::bool THEN coalesce(o.orders,0)::text END,
 'order_value_minor',CASE WHEN @orders::bool THEN coalesce(o.order_value,0)::text END,
 'inquiries',CASE WHEN @orders::bool THEN coalesce(i.inquiries,0)::text END,
 'payment_count',CASE WHEN @finance::bool THEN coalesce(m.payment_count,0)::text END,
 'net_receipts_minor',CASE WHEN @finance::bool THEN coalesce(m.net_receipts,0)::text END
 ))::text,c.age,NULL,NULL,NULL FROM calendar c
 LEFT JOIN history_money m USING(day) LEFT JOIN history_orders o USING(day) LEFT JOIN history_inquiries i USING(day)
)
SELECT f.kind::text AS kind,f.id::text AS id,f.value::text AS value,f.day::int AS day,coalesce(f.order_id::text,'')::text AS order_id,coalesce(n.number,0)::bigint AS order_number,coalesce(p.id::text,'')::text AS product_id,
 concat_ws(E' \u00b7 ',p.name,(SELECT string_agg(o,', ' ORDER BY n) FROM unnest(v.combination) WITH ORDINALITY c(o,n) WHERE n%2=0))::text AS name,
 coalesce(p.unit,'')::text AS unit,
 (CASE WHEN (SELECT count(*) FROM tezroq.warehouses WHERE organization_id= @organization_id::uuid AND store_id= @store_id::uuid)>1 THEN coalesce(b.name||E' \u203a '||w.name,'') ELSE '' END)::text AS warehouse,
 (CASE WHEN f.kind='tasks' THEN o.total::text WHEN f.kind='review' THEN greatest(0,coalesce(rb.paid,0)-CASE WHEN o.status='cancelled' THEN 0 ELSE greatest(0,o.total-coalesce((SELECT sum(r.amount_minor) FROM tezroq.order_returns r WHERE (r.organization_id,r.store_id,r.order_id)=(o.organization_id,o.store_id,o.id)),0)) END)::text ELSE '' END)::text AS total,made.created_at AS created,
 (CASE WHEN f.kind IN ('tasks','review') AND @buyers::bool THEN coalesce(nullif(c.display_name,''),nullif(o.recipient_name,''),o.contact,'') ELSE '' END)::text AS customer
FROM facts f
LEFT JOIN tezroq.orders n ON (n.organization_id,n.store_id,n.id)=(@organization_id::uuid,@store_id::uuid,f.order_id)
LEFT JOIN tezroq.orders o ON f.kind IN ('tasks','review') AND (o.organization_id,o.store_id,o.id)=(@organization_id::uuid,@store_id::uuid,f.order_id)
LEFT JOIN balances rb ON f.kind='review' AND rb.order_id=f.order_id
LEFT JOIN tezroq.order_history made ON (made.organization_id,made.store_id,made.order_id,made.version)=(o.organization_id,o.store_id,o.id,1)
LEFT JOIN tezroq.customer_orders l ON (l.organization_id,l.store_id,l.order_id)=(o.organization_id,o.store_id,o.id)
LEFT JOIN tezroq.customers c ON (c.organization_id,c.id)=(l.organization_id,l.customer_id)
LEFT JOIN tezroq.variants v ON (v.organization_id,v.store_id,v.id)=(@organization_id::uuid,@store_id::uuid,f.variant_id)
LEFT JOIN tezroq.products p ON (p.organization_id,p.store_id,p.id)=(v.organization_id,v.store_id,v.product_id)
LEFT JOIN tezroq.warehouses w ON (w.organization_id,w.store_id,w.id)=(@organization_id::uuid,@store_id::uuid,f.warehouse_id)
LEFT JOIN tezroq.branches b ON (b.organization_id,b.store_id,b.id)=(w.organization_id,w.store_id,w.branch_id)
ORDER BY f.kind,f.day,p.name,made.created_at,f.id;

-- name: GetDailyReport :one
SELECT tezroq.daily_report(@organization_id::uuid,@store_id::uuid,@day::date,@cursor::text)::jsonb AS report;

-- name: GetRangeReport :one
WITH days AS MATERIALIZED (
 SELECT d::date AS day,tezroq.daily_report(@organization_id::uuid,@store_id::uuid,d::date)-'customers'-'next_cursor' AS r
 FROM generate_series(@first_day::date,@last_day::date,interval '1 day') d
), span AS (SELECT min(day) AS first_day,max(day)+1 AS end_day FROM days
), buyers AS (
 SELECT l.customer_id::text AS id,max(c.display_name) AS name,count(*) AS orders,sum(o.total) AS sales
 FROM span CROSS JOIN tezroq.orders o
 JOIN tezroq.stores s ON (s.organization_id,s.id)=(o.organization_id,o.store_id) AND s.currency=o.currency
 JOIN tezroq.order_handovers h ON (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id)
 JOIN tezroq.customer_orders l ON (l.organization_id,l.store_id,l.order_id)=(o.organization_id,o.store_id,o.id)
 JOIN tezroq.customers c ON (c.organization_id,c.id)=(l.organization_id,l.customer_id)
 WHERE o.organization_id= @organization_id::uuid AND o.store_id= @store_id::uuid AND h.created_at>=span.first_day::timestamp AT TIME ZONE s.time_zone
 AND h.created_at<span.end_day::timestamp AT TIME ZONE s.time_zone
 GROUP BY l.customer_id ORDER BY sales DESC,l.customer_id LIMIT 10
)
SELECT jsonb_build_object('from',min(day),'to',max(day),'currency',max(r->>'currency'),
 'inquiries',sum((r->>'inquiries')::bigint),'orders',sum((r->>'orders')::bigint),
 'order_value_minor',sum((r->>'order_value_minor')::numeric)::text,'completed_orders',sum((r->>'completed_orders')::bigint),'payment_count',sum((r->>'payment_count')::bigint),
 'sales_minor',sum((r->>'sales_minor')::numeric)::text,'receipts_minor',sum((r->>'receipts_minor')::numeric)::text,
 'refunds_minor',sum((r->>'refunds_minor')::numeric)::text,'expenses_minor',sum((r->>'expenses_minor')::numeric)::text,
 'cost_minor',sum((r->>'cost_minor')::numeric)::text,'cost_incomplete',bool_or((r->>'cost_incomplete')::boolean),
 'journal_warning',bool_or((r->>'journal_warning')::boolean),
 'days',jsonb_agg(r-'currency'-'cost_incomplete'-'journal_warning' ORDER BY day),
 'customers',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'orders',orders,'sales_minor',sales::text) ORDER BY sales DESC,id),'[]') FROM buyers))::jsonb AS report
 FROM days;

-- name: CreateSalesExport :one
INSERT INTO tezroq.sales_exports(organization_id,store_id,requester,business_day)
VALUES (@organization_id,@store_id,@requester,@business_day) RETURNING id::text;

-- name: GetSalesExport :one
SELECT csv FROM tezroq.sales_exports
WHERE organization_id= @organization_id AND store_id= @store_id AND requester= @requester AND id= @id;


-- name: HasStoreOrders :one
SELECT EXISTS (SELECT 1 FROM tezroq.orders WHERE organization_id= @organization_id AND store_id= @store_id) AS has_orders;
