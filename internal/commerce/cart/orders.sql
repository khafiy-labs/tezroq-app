SELECT o.id::text AS id,o.status,o.currency,o.total::text AS total_minor,h.version,o.delivery_minor::text AS delivery_minor
 FROM tezroq.orders o JOIN LATERAL (
 SELECT version,assignee FROM tezroq.order_history
 WHERE organization_id=o.organization_id AND store_id=o.store_id AND order_id=o.id
 ORDER BY version DESC LIMIT 1) h ON true
 WHERE o.organization_id=$1 AND o.store_id=$2 AND o.branch_id IS NOT NULL
