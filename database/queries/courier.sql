-- name: GetCourierTask :one
SELECT status,assignee::text AS assignee,cash_authorized FROM tezroq.courier_fulfillments
WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id;

-- name: AssignCourierTask :exec
INSERT INTO tezroq.courier_fulfillments(organization_id,store_id,order_id,assignee,status,cash_authorized)
VALUES(@organization_id,@store_id,@order_id,@assignee,'assigned',@cash_authorized)
ON CONFLICT(organization_id,store_id,order_id) DO UPDATE SET assignee=excluded.assignee,cash_authorized=excluded.cash_authorized,updated_at=clock_timestamp();

-- name: DispatchCourierTask :exec
UPDATE tezroq.courier_fulfillments SET status='on_road',handed_at=clock_timestamp(),updated_at=clock_timestamp()
WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id;

-- name: SetCourierTaskStatus :exec
UPDATE tezroq.courier_fulfillments SET status= @status::text,delivered_at=CASE WHEN @status::text='delivered' THEN clock_timestamp() END,updated_at=clock_timestamp()
WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id;

-- name: GetCourierCashCurrency :one
SELECT currency FROM tezroq.orders WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id;

-- name: RecordCourierCash :exec
INSERT INTO tezroq.courier_cash(organization_id,store_id,order_id,payment_id,courier_id)
VALUES(@organization_id,@store_id,@order_id,@payment_id,@courier_id);

-- name: SettleCourierCash :execrows
UPDATE tezroq.courier_cash SET settled_at=clock_timestamp(),settled_by= @actor_id
WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id AND payment_id= @payment_id AND settled_at IS NULL;

-- name: ListCourierOptions :many
SELECT a.user_id::text AS id,coalesce(nullif(u.name,''),u.email,'')::text AS name
FROM tezroq.memberships a JOIN tezroq.users u ON u.id=a.user_id
WHERE a.organization_id= @organization_id AND a.store_id= @store_id AND a.role='courier' AND a.blocked_at IS NULL ORDER BY 2,1;

-- name: ListCourierCash :many
SELECT c.payment_id::text AS payment_id,p.amount_minor::text AS amount_minor,coalesce(nullif(u.name,''),u.email,'')::text AS name,(c.settled_at IS NOT NULL)::bool AS settled
FROM tezroq.courier_cash c JOIN tezroq.payments p ON (p.organization_id,p.store_id,p.id)=(c.organization_id,c.store_id,c.payment_id)
JOIN tezroq.users u ON u.id=c.courier_id WHERE c.organization_id= @organization_id AND c.store_id= @store_id AND c.order_id= @order_id ORDER BY c.collected_at;

-- name: CloseCourierReturn :exec
UPDATE tezroq.courier_fulfillments f SET status='returned',updated_at=clock_timestamp()
WHERE f.organization_id= @organization_id AND f.store_id= @store_id AND f.order_id= @order_id AND f.status='returning'
AND NOT EXISTS(SELECT FROM tezroq.order_items i WHERE (i.organization_id,i.store_id,i.order_id)=(f.organization_id,f.store_id,f.order_id)
AND i.quantity > coalesce((SELECT sum(r.quantity) FROM tezroq.order_returns r WHERE (r.organization_id,r.store_id,r.order_id,r.line_no)=(i.organization_id,i.store_id,i.order_id,i.line_no) AND r.received_at IS NOT NULL),0));

-- name: CancelCourierTask :exec
UPDATE tezroq.courier_fulfillments SET status='cancelled',updated_at=clock_timestamp()
WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id;
