-- name: StartPickup :execrows
INSERT INTO tezroq.pickup_fulfillments(organization_id,store_id,order_id,ready_at,duration_minutes,due_at)
SELECT o.organization_id,o.store_id,o.id,statement_timestamp(),(o.payment_snapshot->'deadlines'->>'pickup_minutes')::integer,
 statement_timestamp()+(o.payment_snapshot->'deadlines'->>'pickup_minutes')::integer*interval '1 minute'
FROM tezroq.orders o
WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.id= @order_id
 AND o.status='ready' AND o.recipient_phone IS NULL AND o.payment_snapshot ? 'deadlines'
ON CONFLICT DO NOTHING;

-- name: GetPickup :one
SELECT ready_at,due_at,agreed_at,overdue_at,handed_at,cancelled_at
FROM tezroq.pickup_fulfillments WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id;

-- name: RecordPickupHandover :execrows
UPDATE tezroq.pickup_fulfillments SET handed_at=clock_timestamp(),handed_by= @actor_id
WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id AND handed_at IS NULL AND cancelled_at IS NULL;

-- name: CancelPickup :exec
UPDATE tezroq.pickup_fulfillments SET cancelled_at=clock_timestamp()
WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id AND handed_at IS NULL AND cancelled_at IS NULL;

-- name: ReschedulePickup :execrows
UPDATE tezroq.pickup_fulfillments SET agreed_at= @appointment::timestamptz,
 due_at=greatest(ready_at,@appointment::timestamptz)+duration_minutes*interval '1 minute',overdue_at=NULL
WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id AND handed_at IS NULL AND cancelled_at IS NULL
 AND @appointment::timestamptz>clock_timestamp();

-- name: DuePickups :many
SELECT organization_id,store_id,order_id FROM tezroq.pickup_fulfillments
WHERE handed_at IS NULL AND cancelled_at IS NULL AND overdue_at IS NULL AND due_at<=clock_timestamp()
ORDER BY due_at,organization_id,store_id,order_id LIMIT 100;

-- name: MarkPickupOverdue :execrows
UPDATE tezroq.pickup_fulfillments SET overdue_at=clock_timestamp()
WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id
 AND handed_at IS NULL AND cancelled_at IS NULL AND overdue_at IS NULL AND due_at<=clock_timestamp();
