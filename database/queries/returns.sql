-- name: FindReturnRequest :one
SELECT id::text,request_hash,amount_minor FROM tezroq.order_returns
WHERE organization_id= @organization_id AND store_id= @store_id AND actor_id= @actor_id AND request_key= @request_key;

-- Quantity and money allocated cumulatively so returning every unit sums to
-- exactly the frozen discounted line value. Order lock is held by caller.
-- name: ApproveReturnLine :one
INSERT INTO tezroq.order_returns(organization_id,store_id,order_id,line_no,quantity,amount_minor,actor_id,reason,request_key,request_hash)
SELECT i.organization_id,i.store_id,i.order_id,i.line_no,@quantity::numeric,
 (round((i.gross-i.discount)::numeric*(prior.quantity + @quantity::numeric)/i.quantity)-prior.amount)::bigint,
 @actor_id,@reason,@request_key,@request_hash
FROM tezroq.order_items i
CROSS JOIN LATERAL (SELECT coalesce(sum(r.quantity),0) quantity,coalesce(sum(r.amount_minor),0) amount
 FROM tezroq.order_returns r WHERE (r.organization_id,r.store_id,r.order_id,r.line_no)=(i.organization_id,i.store_id,i.order_id,i.line_no)) prior
WHERE i.organization_id= @organization_id AND i.store_id= @store_id AND i.order_id= @order_id AND i.line_no= @line_no
 AND @quantity::numeric>0 AND prior.quantity + @quantity::numeric<=i.quantity
 AND (i.unit NOT IN ('dona','piece','pcs') OR @quantity::numeric=trunc(@quantity::numeric))
ON CONFLICT DO NOTHING RETURNING id::text,amount_minor;

-- name: ListOrderReturns :many
SELECT r.id::text AS id,r.line_no,i.variant_id::text AS variant_id,i.name,i.unit,trim_scale(r.quantity)::text AS quantity,r.amount_minor::text AS amount_minor,r.reason,r.created_at,r.received_at,
 coalesce(r.good_quantity::text,'')::text AS good_quantity,coalesce(r.warehouse_id::text,'')::text AS warehouse_id
FROM tezroq.order_returns r JOIN tezroq.order_items i ON (i.organization_id,i.store_id,i.order_id,i.line_no)=(r.organization_id,r.store_id,r.order_id,r.line_no)
WHERE r.organization_id= @organization_id AND r.store_id= @store_id AND r.order_id= @order_id ORDER BY r.created_at,r.id;

-- name: GetReturnLine :one
SELECT i.variant_id::text AS variant_id,i.unit,r.quantity::text AS quantity,r.received_at,coalesce(r.received_by::text,'')::text AS received_by,r.receive_key,r.receive_hash
FROM tezroq.order_returns r JOIN tezroq.order_items i ON (i.organization_id,i.store_id,i.order_id,i.line_no)=(r.organization_id,r.store_id,r.order_id,r.line_no)
WHERE r.organization_id= @organization_id AND r.store_id= @store_id AND r.order_id= @order_id AND r.id= @id;

-- name: AcceptReturnStock :execrows
UPDATE tezroq.order_returns SET received_at=clock_timestamp(),received_by= @actor_id,warehouse_id= @warehouse_id,
 good_quantity= @good_quantity::numeric,receive_key= @receive_key,receive_hash= @receive_hash
WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id AND id= @id AND received_at IS NULL
 AND @good_quantity::numeric>=0 AND @good_quantity::numeric<=quantity;

-- name: GetReturnWarehouseBranch :one
SELECT branch_id::text FROM tezroq.warehouses WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id;

-- name: GetApprovedReturnsTotal :one
SELECT coalesce(sum(amount_minor),0)::bigint FROM tezroq.order_returns WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id;

-- name: OrderHasHandover :one
SELECT EXISTS(SELECT FROM tezroq.order_handovers WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id);
