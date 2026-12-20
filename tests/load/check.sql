SET search_path = tezroq,public;
SELECT count(*) stores, (SELECT count(*) FROM products) products,
 (SELECT count(*) FROM variants) variants, (SELECT count(*) FROM orders) orders,
 (SELECT count(*) FROM telegram_updates) callbacks FROM stores;
SELECT blks_hit,blks_read,deadlocks FROM pg_stat_database WHERE datname=current_database();
SELECT count(*) pending, max(now()-created_at) oldest FROM outbox WHERE dispatched_at IS NULL;
DO $$
BEGIN
 IF EXISTS (SELECT FROM orders o WHERE request_key LIKE 'seed%' AND NOT EXISTS (SELECT FROM warehouses w WHERE (w.organization_id,w.store_id,w.branch_id)=(o.organization_id,o.store_id,o.branch_id))) THEN RAISE EXCEPTION 'seed branch mismatch'; END IF;
 IF EXISTS (
 SELECT FROM stock_balances b FULL JOIN
 (SELECT organization_id,store_id,warehouse_id,variant_id,sum(hand_delta) physical,sum(reserved_delta) held
 FROM stock_movements GROUP BY 1,2,3,4) m USING(organization_id,store_id,warehouse_id,variant_id)
 WHERE on_hand IS DISTINCT FROM physical OR reserved IS DISTINCT FROM held OR on_hand<reserved OR reserved<0
 ) THEN RAISE EXCEPTION 'stock drift'; END IF;
 IF EXISTS (SELECT FROM journal_lines GROUP BY organization_id,store_id,currency,kind,source_id
 HAVING sum(debit_minor)<>sum(credit_minor)) THEN RAISE EXCEPTION 'journal drift'; END IF;
 IF EXISTS (SELECT FROM orders o WHERE source IS NOT NULL AND total IS DISTINCT FROM
 (SELECT sum(gross-discount) FROM order_items i WHERE (i.organization_id,i.store_id,i.order_id)=(o.organization_id,o.store_id,o.id)))
 THEN RAISE EXCEPTION 'order drift'; END IF;
END $$;
