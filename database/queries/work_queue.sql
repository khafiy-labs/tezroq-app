-- name: GetWorkQueue :many
-- The queue is independent of whether new sales are open or menu items hidden.
-- Every scoped order is filtered before deriving work; counts are not store-wide
-- for branch employees. Only small identifiers and deadlines leave this query.
WITH visible AS (
 SELECT o.* FROM tezroq.orders o WHERE o.organization_id= @organization_id::uuid AND o.store_id= @store_id::uuid AND @orders::bool
 AND (@branches::uuid[] IS NULL OR o.branch_id=ANY(@branches::uuid[]))
), balances AS (
 SELECT p.order_id,sum(p.amount_minor-coalesce((SELECT sum(CASE d.kind WHEN 'refund' THEN d.amount_minor ELSE -d.amount_minor END) FROM tezroq.disbursements d WHERE (d.organization_id,d.store_id,d.payment_id)=(p.organization_id,p.store_id,p.id)),0)) AS net
 FROM tezroq.payments p JOIN visible o ON (p.organization_id,p.store_id,p.order_id)=(o.organization_id,o.store_id,o.id) GROUP BY p.order_id
), facts AS (
 SELECT o.*,coalesce(b.net,0) AS net,
 coalesce((SELECT sum(r.amount_minor) FROM tezroq.order_returns r WHERE (r.organization_id,r.store_id,r.order_id)=(o.organization_id,o.store_id,o.id)),0) AS returned,
 a.status AS attempt_status,a.review_due_at,a.id AS attempt_id,g.deadline AS retry_deadline,coalesce(rv.no_money_confirmed,false) AS no_money_confirmed,
 p.due_at AS pickup_due,p.handed_at AS pickup_handed,p.cancelled_at AS pickup_cancelled,f.status AS courier_status,
 r.expires_at AS hold_due,r.status AS hold_status,t.status AS production_status,
 h.created_at AS placed
 FROM visible o LEFT JOIN balances b ON b.order_id=o.id
 LEFT JOIN LATERAL (SELECT a.status,a.review_due_at,a.id FROM tezroq.payment_attempts a WHERE (a.organization_id,a.store_id,a.order_id)=(o.organization_id,o.store_id,o.id) ORDER BY a.created_at DESC,a.id DESC LIMIT 1) a ON true
 LEFT JOIN tezroq.receipt_reviews rv ON (rv.organization_id,rv.store_id,rv.attempt_id)=(o.organization_id,o.store_id,a.id)
 LEFT JOIN LATERAL (SELECT max(deadline) deadline FROM tezroq.transfer_retry_grants g WHERE (g.organization_id,g.store_id,g.attempt_id)=(o.organization_id,o.store_id,a.id)) g ON true
 LEFT JOIN tezroq.reservations r ON (r.organization_id,r.store_id,r.id)=(o.organization_id,o.store_id,o.reservation_id)
 LEFT JOIN tezroq.production_tasks t ON (t.organization_id,t.store_id,t.order_id)=(o.organization_id,o.store_id,o.id)
 LEFT JOIN tezroq.pickup_fulfillments p ON (p.organization_id,p.store_id,p.order_id)=(o.organization_id,o.store_id,o.id)
 LEFT JOIN tezroq.courier_fulfillments f ON (f.organization_id,f.store_id,f.order_id)=(o.organization_id,o.store_id,o.id)
 JOIN tezroq.order_history h ON (h.organization_id,h.store_id,h.order_id,h.version)=(o.organization_id,o.store_id,o.id,1)
), work AS (
 SELECT 'receipt'::text AS kind,o.id AS id,o.id AS order_id,coalesce(a.review_due_at,a.submitted_at,a.created_at) AS due FROM visible o JOIN tezroq.payment_attempts a ON (a.organization_id,a.store_id,a.order_id)=(o.organization_id,o.store_id,o.id) WHERE @finance::bool AND a.status='pending_review' AND a.method='transfer' AND a.receipt_id IS NOT NULL
 UNION ALL SELECT 'retry',id,id,coalesce(retry_deadline,placed) FROM facts WHERE @finance::bool AND status NOT IN ('completed','cancelled') AND payment_method='transfer' AND attempt_status='rejected' AND (no_money_confirmed OR retry_deadline IS NOT NULL)
 UNION ALL SELECT 'confirm',id,id,placed FROM facts WHERE @updates::bool AND status='pending' AND coalesce(attempt_status,'') NOT IN ('pending_review','rejected')
 AND stock_review_at IS NULL AND NOT (hold_status='active' AND hold_due<=statement_timestamp()) AND net>=CASE WHEN payment_method IN ('transfer','click') AND required_advance=0 THEN total ELSE required_advance END
 UNION ALL SELECT 'hold_overdue',id,id,hold_due FROM facts WHERE @updates::bool AND status='pending' AND hold_status='active' AND hold_due<=statement_timestamp()
 UNION ALL SELECT CASE WHEN production_status='review' THEN 'production_review' ELSE 'prepare' END,id,id,placed FROM facts WHERE @updates::bool AND status IN ('confirmed','processing')
 UNION ALL SELECT 'pickup_overdue',id,id,pickup_due FROM facts WHERE @updates::bool AND status='ready' AND pickup_handed IS NULL AND pickup_cancelled IS NULL AND pickup_due<=statement_timestamp()
 UNION ALL SELECT 'finish',id,id,placed FROM facts WHERE @updates::bool AND status='handed_over'
 UNION ALL SELECT CASE WHEN courier_status='delivered' OR pickup_handed IS NOT NULL THEN 'finish' WHEN recipient_phone IS NULL THEN 'pickup' ELSE 'delivery' END,id,id,coalesce(pickup_due,placed) FROM facts WHERE @updates::bool AND status='ready' AND coalesce(courier_status,'') NOT IN ('failed','returning','returned') AND NOT (pickup_due IS NOT NULL AND pickup_handed IS NULL AND pickup_cancelled IS NULL AND pickup_due<=statement_timestamp())
 UNION ALL SELECT 'uncertain',id,id,placed FROM facts WHERE @finance::bool AND (stock_review_at IS NOT NULL OR payment_method='transfer' AND attempt_status='rejected' AND NOT no_money_confirmed AND retry_deadline IS NULL OR EXISTS(SELECT FROM tezroq.payment_attempts a JOIN tezroq.provider_transactions p ON (p.organization_id,p.store_id,p.attempt_id)=(a.organization_id,a.store_id,a.id) WHERE (a.organization_id,a.store_id,a.order_id)=(facts.organization_id,facts.store_id,facts.id) AND p.state='prepared') OR EXISTS(SELECT FROM tezroq.refund_holds h JOIN tezroq.payments p ON (h.organization_id,h.store_id,h.payment_id)=(p.organization_id,p.store_id,p.id)
 WHERE (p.organization_id,p.store_id,p.order_id)=(facts.organization_id,facts.store_id,facts.id) AND h.provider_hold AND h.cancelled_at IS NULL
 AND NOT EXISTS(SELECT FROM tezroq.disbursements d WHERE (d.organization_id,d.store_id,d.payment_id)=(h.organization_id,h.store_id,h.payment_id) AND d.kind='refund' AND d.source=h.source)))
 UNION ALL SELECT 'refund',id,id,placed FROM facts WHERE @finance::bool AND net>CASE WHEN status='cancelled' THEN 0 ELSE greatest(0,total-returned) END
 UNION ALL SELECT 'return_stock',id,id,placed FROM facts WHERE (@inventory::bool OR @updates::bool) AND (courier_status IN ('failed','returning') OR @inventory::bool AND EXISTS(SELECT FROM tezroq.order_returns r WHERE (r.organization_id,r.store_id,r.order_id)=(facts.organization_id,facts.store_id,facts.id) AND r.received_at IS NULL))
 UNION ALL SELECT 'cash_settle',o.id,o.id,c.collected_at FROM visible o JOIN tezroq.courier_cash c ON (c.organization_id,c.store_id,c.order_id)=(o.organization_id,o.store_id,o.id) WHERE @finance::bool AND c.settled_at IS NULL
 UNION ALL SELECT 'inquiry',m.conversation_id,NULL,m.created_at FROM tezroq.chat_messages m JOIN tezroq.chat_conversations c ON (c.organization_id,c.store_id,c.id)=(m.organization_id,m.store_id,m.conversation_id)
 WHERE @chat::bool AND m.organization_id= @organization_id::uuid AND m.store_id= @store_id::uuid AND m.inquiry_key IS NOT NULL AND m.order_id IS NULL AND c.status='open'
 AND NOT EXISTS(SELECT FROM tezroq.quotes q WHERE (q.organization_id,q.store_id,q.inquiry_id)=(m.organization_id,m.store_id,m.id) AND q.status IN ('quoted','accepted','converted'))
 UNION ALL SELECT 'chat',c.id,NULL,coalesce(c.last_message_at,c.created_at) FROM tezroq.chat_conversations c WHERE @chat::bool AND c.organization_id= @organization_id::uuid AND c.store_id= @store_id::uuid AND c.status='open' AND c.unread>0
 UNION ALL SELECT 'courier',f.order_id,NULL,f.updated_at FROM tezroq.courier_fulfillments f WHERE @courier::bool AND f.organization_id= @organization_id::uuid AND f.store_id= @store_id::uuid AND f.assignee= @actor_id::uuid AND f.status IN ('assigned','on_road','failed','returning','delivered') AND EXISTS(SELECT FROM tezroq.orders o WHERE (o.organization_id,o.store_id,o.id)=(f.organization_id,f.store_id,f.order_id) AND (o.status='ready' OR o.status='cancelled' AND f.status IN ('failed','returning')))
), unique_work AS (
 SELECT kind,id,order_id,min(due) AS due FROM work GROUP BY kind,id,order_id
), ranked AS (
 SELECT kind,id,order_id,due,count(*) OVER(PARTITION BY kind) AS count,row_number() OVER(PARTITION BY kind ORDER BY due,id) AS rank FROM unique_work
)
SELECT r.kind::text AS kind,r.id::text AS id,coalesce(r.order_id::text,'')::text AS order_id,o.number AS order_number,r.due::timestamptz AS due,r.count::bigint AS count
FROM ranked r LEFT JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.id)=(@organization_id::uuid,@store_id::uuid,r.order_id) WHERE r.rank<=10 ORDER BY r.kind,r.due,r.id;
