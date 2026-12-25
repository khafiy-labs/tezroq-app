-- An empty ID is generated. The deadline is a copy of the reservation, which the
-- same transaction made.
-- name: CreateOrder :one
INSERT INTO tezroq.orders(organization_id,store_id,id,actor_id,request_key,request_hash,contact,currency,total,reservation_id,media_ids,source,policy_version,pricing_revision,branch_id,recipient_phone,delivery_zone,delivery_minor,required_advance,recipient_name,buyer_comment,payment_method,payment_snapshot,pickup_point,hold_expires_at)
VALUES (@organization_id,@store_id,coalesce(nullif(@id::text,'')::uuid,gen_random_uuid()),@actor_id,@request_key,@request_hash,@contact,@currency,@total,@reservation_id,
 coalesce(@media_ids::uuid[],'{}'),@source,@policy_version,@pricing_revision,@branch_id::uuid,nullif(@recipient_phone::text,''),nullif(@delivery_zone::text,''),@delivery_minor,@required_advance,
 nullif(@recipient_name::text,''),nullif(@buyer_comment::text,''),nullif(@payment_method::text,''),@payment_snapshot,@pickup_point,
 (SELECT r.expires_at FROM tezroq.reservations r WHERE r.organization_id= @organization_id AND r.store_id= @store_id AND r.id= @reservation_id))
RETURNING id::text;

-- name: StartOrderHistory :exec
INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason,address,location)
VALUES (@organization_id,@store_id,@order_id,1,@actor_id,'pending',@reason,@address,@location);

-- name: FlagStockReview :execrows
UPDATE tezroq.orders o SET stock_review_at=clock_timestamp() FROM tezroq.reservations r
WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.id= @id AND o.stock_review_at IS NULL
AND (r.organization_id,r.store_id,r.id)=(o.organization_id,o.store_id,o.reservation_id)
AND (r.status='released' OR (r.status='active' AND r.expires_at<=clock_timestamp()));

-- name: ClearRefundedStockReview :exec
UPDATE tezroq.orders o SET stock_review_at=NULL
WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.id= @id AND o.status='cancelled' AND o.stock_review_at IS NOT NULL
AND (SELECT coalesce(sum(p.amount_minor-coalesce((SELECT sum(CASE d.kind WHEN 'refund' THEN d.amount_minor WHEN 'reversal' THEN -d.amount_minor ELSE 0 END)
 FROM tezroq.disbursements d WHERE (d.organization_id,d.store_id,d.payment_id)=(p.organization_id,p.store_id,p.id)),0)),0) FROM tezroq.payments p
 WHERE (p.organization_id,p.store_id,p.order_id)=(o.organization_id,o.store_id,o.id))=0;

-- name: AddReceiptReview :exec
INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,previous_status,reason,address,location,assignee,internal_note,refund_required)
SELECT h.organization_id,h.store_id,h.order_id,h.version+1,@actor_id::uuid,h.status,h.status,@reason::text,h.address,h.location,h.assignee,h.internal_note,h.refund_required
FROM tezroq.order_history h WHERE h.organization_id= @organization_id AND h.store_id= @store_id AND h.order_id= @order_id ORDER BY h.version DESC LIMIT 1;

-- name: GetCourierContact :one
SELECT o.branch_id::text AS branch_id,o.recipient_phone::text AS recipient_phone,h.address::text AS address,coalesce(o.recipient_name,'')::text AS recipient_name,o.contact,h.location
FROM tezroq.orders o JOIN tezroq.order_history h ON (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id)
WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.id= @id AND h.assignee= @assignee::uuid
AND h.version=(SELECT max(x.version) FROM tezroq.order_history x WHERE (x.organization_id,x.store_id,x.order_id)=(o.organization_id,o.store_id,o.id))
AND o.recipient_phone IS NOT NULL AND (o.status NOT IN ('completed','cancelled') OR o.status='cancelled' AND EXISTS(SELECT FROM tezroq.courier_fulfillments f WHERE (f.organization_id,f.store_id,f.order_id)=(o.organization_id,o.store_id,o.id) AND f.status IN ('failed','returning')));

-- name: GetOrderBranch :one
SELECT branch_id::text AS branch_id,(recipient_phone IS NOT NULL)::bool AS delivery FROM tezroq.orders
WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id AND branch_id IS NOT NULL;

-- Without a new point the same address keeps its point.
-- name: AddAddressEdit :execrows
INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,status,reason,address,location,assignee,edit_key,edit_hash)
SELECT h.organization_id,h.store_id,h.order_id,h.version+1,@actor_id::uuid,h.status,@reason::text,@address::text,
 CASE WHEN sqlc.narg(location)::jsonb IS NOT NULL THEN sqlc.narg(location)::jsonb WHEN btrim(h.address)=btrim(@address::text) THEN h.location END,
 h.assignee,@edit_key::text,@edit_hash::bytea
FROM tezroq.order_history h
WHERE h.organization_id= @organization_id AND h.store_id= @store_id AND h.order_id= @order_id AND h.version= @version AND h.status='pending'
ON CONFLICT DO NOTHING;

-- name: GetEditHash :one
SELECT edit_hash FROM tezroq.order_history
WHERE organization_id= @organization_id AND store_id= @store_id AND actor_id= @actor_id AND edit_key= @edit_key::text;

-- name: LockOrder :one
SELECT branch_id::text AS branch_id,status,reservation_id::text AS reservation_id,total,required_advance,coalesce(payment_method,'')::text AS payment_method
FROM tezroq.orders WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id AND branch_id IS NOT NULL FOR UPDATE;

-- name: LockOrderFacts :one
SELECT o.required_advance,(o.recipient_phone IS NOT NULL)::bool AS delivery,
 coalesce(o.source='buyer' AND o.payment_snapshot ? 'deadlines' AND r.slot_id IS NULL,false)::bool AS quick_ready
FROM tezroq.orders o JOIN tezroq.reservations r ON (r.organization_id,r.store_id,r.id)=(o.organization_id,o.store_id,o.reservation_id)
WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.id= @id FOR UPDATE OF o;

-- name: GetTransitionHash :one
SELECT transition_hash FROM tezroq.order_history
WHERE organization_id= @organization_id AND store_id= @store_id AND actor_id= @actor_id AND transition_key= @transition_key::text;

-- name: AddTransition :execrows
INSERT INTO tezroq.order_history(organization_id,store_id,order_id,version,actor_id,previous_status,status,reason,address,location,internal_note,assignee,refund_required,transition_key,transition_hash)
SELECT h.organization_id,h.store_id,h.order_id,h.version+1,@actor_id::uuid,h.status,coalesce(nullif(@next_status::text,''),h.status),@reason::text,h.address,h.location,
 nullif(@note::text,''),coalesce(nullif(@assignee::text,'')::uuid,h.assignee),@refund_required::bool,@transition_key::text,@transition_hash::bytea
FROM tezroq.order_history h
WHERE h.organization_id= @organization_id AND h.store_id= @store_id AND h.order_id= @order_id AND h.version= @version AND h.status= @status
ON CONFLICT DO NOTHING;

-- name: SetOrderStatus :exec
UPDATE tezroq.orders SET status= @status::text,reservation_id= @reservation_id,
 stock_review_at=CASE WHEN @status::text IN ('confirmed','cancelled') THEN NULL ELSE stock_review_at END
WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id;

-- The receipts of an order without its refunds.
-- name: GetPaidTotal :one
SELECT coalesce(sum(p.amount_minor-coalesce((SELECT sum(CASE d.kind WHEN 'refund' THEN d.amount_minor WHEN 'reversal' THEN -d.amount_minor ELSE 0 END)
 FROM tezroq.disbursements d WHERE d.payment_id=p.id),0)),0)::bigint AS paid
FROM tezroq.payments p WHERE p.order_id= @order_id;

-- name: GetOrder :one
SELECT o.id::text AS id,o.number AS order_number,o.branch_id::text AS branch_id,o.status,o.currency,o.total::text AS total,h.version,coalesce(h.assignee::text,'')::text AS assignee,coalesce(h.address,'')::text AS address,
 o.delivery_minor::text AS delivery_minor,o.required_advance::text AS required_advance,o.contact,coalesce(o.recipient_name,'')::text AS recipient_name,
 coalesce(o.recipient_phone,'')::text AS recipient_phone,coalesce(o.buyer_comment,'')::text AS buyer_comment,h.location
FROM tezroq.orders o JOIN tezroq.order_history h ON (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id)
WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.id= @id AND o.branch_id IS NOT NULL
ORDER BY h.version DESC LIMIT 1;

-- The query picks one page first, so that only its rows read the lines and the
-- customer. Its filters must stay equal to the filters of CountOrders.
-- A nil list of branches means every branch.
-- name: ListOrders :many
WITH page AS MATERIALIZED (
 SELECT o.id,made.created_at FROM tezroq.orders o
 JOIN tezroq.order_history made ON (made.organization_id,made.store_id,made.order_id,made.version)=(o.organization_id,o.store_id,o.id,1)
 WHERE o.organization_id= @organization_id::uuid AND o.store_id= @store_id::uuid AND o.branch_id IS NOT NULL
 AND (@branches::uuid[] IS NULL OR o.branch_id=ANY(@branches::uuid[]))
 AND (@assignee::text='' OR (SELECT h.assignee::text FROM tezroq.order_history h
 WHERE (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) ORDER BY h.version DESC LIMIT 1)= @assignee::text)
 AND (@search::text='' OR (@search::text LIKE '#_%' OR length(@search::text)>=6) AND strpos(o.id::text,lower(ltrim(@search::text,'#')))>0 OR o.number=sqlc.narg(number)::bigint
 OR @customers::bool AND (strpos(lower(o.recipient_name),lower(@search::text))>0 OR strpos(lower(o.contact),lower(@search::text))>0 OR strpos(o.recipient_phone,@search::text)>0
 OR EXISTS (SELECT FROM tezroq.customer_orders l JOIN tezroq.customers c ON (c.organization_id,c.id)=(l.organization_id,l.customer_id)
 WHERE (l.organization_id,l.store_id,l.order_id)=(o.organization_id,o.store_id,o.id) AND strpos(lower(c.display_name),lower(@search::text))>0)))
 AND (@status::text='' OR o.status= @status::text) AND (sqlc.narg(cursor)::uuid IS NULL OR (made.created_at,o.id)<(
 SELECT x.created_at,x.order_id FROM tezroq.order_history x WHERE x.organization_id= @organization_id::uuid AND x.store_id= @store_id::uuid AND x.order_id=sqlc.narg(cursor)::uuid AND x.version=1))
 ORDER BY made.created_at DESC,o.id DESC LIMIT @page_size
)
SELECT o.id::text AS order_id,o.number AS order_number,o.status,o.currency,o.total::text AS total_minor,o.delivery_minor::text AS delivery_minor,
 (SELECT max(h.version) FROM tezroq.order_history h WHERE (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id))::bigint AS version,
 page.created_at,(o.recipient_phone IS NOT NULL)::bool AS delivery,
 coalesce(CASE WHEN @customers::bool THEN c.display_name END,'')::text AS customer_name,coalesce(CASE WHEN @customers::bool THEN o.contact END,'')::text AS contact,
 coalesce(CASE WHEN @customers::bool THEN o.recipient_name END,'')::text AS recipient_name,coalesce(CASE WHEN @customers::bool THEN o.recipient_phone END,'')::text AS recipient_phone,
 items.name AS item_name,items.count AS item_count,pickup.handed_at AS pickup_handed_at,pickup.overdue_at AS pickup_overdue_at
FROM page JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.id)=(@organization_id::uuid,@store_id::uuid,page.id)
LEFT JOIN tezroq.pickup_fulfillments pickup ON (pickup.organization_id,pickup.store_id,pickup.order_id)=(o.organization_id,o.store_id,o.id)
LEFT JOIN tezroq.customer_orders l ON (l.organization_id,l.store_id,l.order_id)=(o.organization_id,o.store_id,o.id)
LEFT JOIN tezroq.customers c ON (c.organization_id,c.id)=(l.organization_id,l.customer_id)
LEFT JOIN LATERAL (SELECT (array_agg(i.name ORDER BY i.line_no))[1] AS name,count(*) AS count FROM tezroq.order_items i
 WHERE (i.organization_id,i.store_id,i.order_id)=(o.organization_id,o.store_id,o.id)) items ON true
ORDER BY page.created_at DESC,o.id DESC;

-- name: CountOrders :many
SELECT o.status,count(*) AS count FROM tezroq.orders o
WHERE o.organization_id= @organization_id::uuid AND o.store_id= @store_id::uuid AND o.branch_id IS NOT NULL
AND (@branches::uuid[] IS NULL OR o.branch_id=ANY(@branches::uuid[]))
AND (@assignee::text='' OR (SELECT h.assignee::text FROM tezroq.order_history h
WHERE (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) ORDER BY h.version DESC LIMIT 1)= @assignee::text)
AND (@search::text='' OR (@search::text LIKE '#_%' OR length(@search::text)>=6) AND strpos(o.id::text,lower(ltrim(@search::text,'#')))>0 OR o.number=sqlc.narg(number)::bigint
OR @customers::bool AND (strpos(lower(o.recipient_name),lower(@search::text))>0 OR strpos(lower(o.contact),lower(@search::text))>0 OR strpos(o.recipient_phone,@search::text)>0
OR EXISTS (SELECT FROM tezroq.customer_orders l JOIN tezroq.customers c ON (c.organization_id,c.id)=(l.organization_id,l.customer_id)
WHERE (l.organization_id,l.store_id,l.order_id)=(o.organization_id,o.store_id,o.id) AND strpos(lower(c.display_name),lower(@search::text))>0)))
GROUP BY o.status;

-- name: GetOrderDetails :one
SELECT (SELECT h.created_at FROM tezroq.order_history h WHERE (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) AND h.version=1)::timestamptz AS created_at,
 (o.recipient_phone IS NOT NULL)::bool AS delivery,
 o.hold_expires_at,
 current_hold.expires_at AS current_hold_expires_at,hold_store.time_zone AS hold_time_zone,
 coalesce(o.source='buyer' AND o.payment_snapshot ? 'deadlines' AND NOT EXISTS(SELECT FROM tezroq.reservations r WHERE (r.organization_id,r.store_id,r.id)=(o.organization_id,o.store_id,o.reservation_id) AND r.slot_id IS NOT NULL),false)::bool AS quick_ready,
 (SELECT json_agg(json_build_object('status',a.status,'at',a.created_at) ORDER BY a.version) FROM tezroq.order_history a
 WHERE (a.organization_id,a.store_id,a.order_id)=(o.organization_id,o.store_id,o.id) AND a.status IS DISTINCT FROM a.previous_status AND a.edit_key IS NULL)::json AS history,
 (SELECT coalesce(json_agg(json_build_object('id',p.id,'method',p.method,'amount_minor',p.amount_minor::text,'at',p.created_at) ORDER BY p.created_at,p.id),'[]') FROM tezroq.payments p
 WHERE (p.organization_id,p.store_id,p.order_id)=(o.organization_id,o.store_id,o.id))::json AS receipts,
 (SELECT coalesce(json_agg(json_build_object('name',i.name,'sku',i.sku,'quantity',i.quantity::text,'unit',i.unit,'unit_price',i.unit_price::text,
 'total_minor',(i.gross-i.discount)::text,'product_id',v.product_id,
 'options',ARRAY(SELECT u.value FROM unnest(i.combination) WITH ORDINALITY u(value,n) WHERE u.n%2=0 ORDER BY u.n),
 'line_no',i.line_no,'media_id',(SELECT x.media_id FROM tezroq.product_media x WHERE (x.organization_id,x.store_id,x.product_id)=(v.organization_id,v.store_id,v.product_id) ORDER BY x.id LIMIT 1)) ORDER BY i.line_no),'[]')
 FROM tezroq.order_items i LEFT JOIN tezroq.variants v ON (v.organization_id,v.store_id,v.id)=(i.organization_id,i.store_id,i.variant_id)
 WHERE (i.organization_id,i.store_id,i.order_id)=(o.organization_id,o.store_id,o.id))::json AS lines,
 l.customer_id,c.display_name AS customer_name
FROM tezroq.orders o
JOIN tezroq.stores hold_store ON (hold_store.organization_id,hold_store.id)=(o.organization_id,o.store_id)
LEFT JOIN tezroq.reservations current_hold ON (current_hold.organization_id,current_hold.store_id,current_hold.id)=(o.organization_id,o.store_id,o.reservation_id) AND current_hold.status='active' AND o.payment_method='cash'
LEFT JOIN tezroq.customer_orders l ON (l.organization_id,l.store_id,l.order_id)=(o.organization_id,o.store_id,o.id)
LEFT JOIN tezroq.customers c ON (c.organization_id,c.id)=(l.organization_id,l.customer_id)
WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.id= @id;

-- name: ListBuyerOrders :many
SELECT o.id::text AS order_id,o.number AS order_number,o.status,o.currency,o.total::text AS total_minor,h.created_at,
 (SELECT json_agg(json_build_object('variant_id',i.variant_id,'name',i.name,
 'options',ARRAY(SELECT u.v FROM unnest(i.combination) WITH ORDINALITY u(v,n) WHERE u.n%2=0 ORDER BY u.n),
 'quantity',trim_scale(i.quantity)::text,'unit',i.unit,'total_minor',(i.gross-i.discount)::text) ORDER BY i.line_no)
 FROM tezroq.order_items i WHERE (i.organization_id,i.store_id,i.order_id)=(o.organization_id,o.store_id,o.id))::json AS lines
FROM tezroq.orders o JOIN tezroq.order_history h ON (h.organization_id,h.store_id,h.order_id)=(o.organization_id,o.store_id,o.id) AND h.version=1
WHERE o.organization_id= @organization_id::uuid AND o.store_id= @store_id::uuid AND o.actor_id= @actor_id::uuid AND (@cursor::text='' OR (h.created_at,o.id)<(
 SELECT x.created_at,x.order_id FROM tezroq.order_history x WHERE x.organization_id= @organization_id::uuid AND x.store_id= @store_id::uuid AND x.actor_id= @actor_id::uuid AND x.order_id=nullif(@cursor::text,'')::uuid AND x.version=1))
ORDER BY h.created_at DESC,o.id DESC LIMIT @page_size;

-- name: GetBuyerOrder :one
SELECT o.id::text AS order_id,o.number AS order_number,o.status,o.currency,o.total::text AS total_minor,o.delivery_minor::text AS delivery_minor,
 o.contact,coalesce(o.recipient_name,'')::text AS recipient_name,coalesce(o.recipient_phone,'')::text AS recipient_phone,o.required_advance::text AS advance_minor,(o.recipient_phone IS NOT NULL)::bool AS delivery,o.buyer_comment AS comment,o.pickup_point,o.hold_expires_at,
 current_hold.expires_at AS current_hold_expires_at,hold_store.time_zone AS hold_time_zone,
 (SELECT a.address FROM tezroq.order_history a WHERE (a.organization_id,a.store_id,a.order_id)=(o.organization_id,o.store_id,o.id) ORDER BY a.version DESC LIMIT 1) AS address,
 (SELECT json_agg(json_build_object('status',a.status,'at',a.created_at) ORDER BY a.version) FROM tezroq.order_history a
 WHERE (a.organization_id,a.store_id,a.order_id)=(o.organization_id,o.store_id,o.id) AND a.status IS DISTINCT FROM a.previous_status AND a.edit_key IS NULL)::json AS history,
 (SELECT json_agg(json_build_object('variant_id',i.variant_id,'name',i.name,
 'options',ARRAY(SELECT u.v FROM unnest(i.combination) WITH ORDINALITY u(v,n) WHERE u.n%2=0 ORDER BY u.n),
 'quantity',trim_scale(i.quantity)::text,'unit',i.unit,'total_minor',(i.gross-i.discount)::text) ORDER BY i.line_no)
 FROM tezroq.order_items i WHERE (i.organization_id,i.store_id,i.order_id)=(o.organization_id,o.store_id,o.id))::json AS lines
FROM tezroq.orders o
JOIN tezroq.stores hold_store ON (hold_store.organization_id,hold_store.id)=(o.organization_id,o.store_id)
LEFT JOIN tezroq.reservations current_hold ON (current_hold.organization_id,current_hold.store_id,current_hold.id)=(o.organization_id,o.store_id,o.reservation_id) AND current_hold.status='active' AND o.payment_method='cash'
WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.actor_id= @actor_id AND o.id::text= @id::text;

-- The numbers that people see. An ID of another store has no row.
-- name: ListOrderNumbers :many
SELECT id::text AS id,number FROM tezroq.orders WHERE organization_id= @organization_id AND store_id= @store_id AND id=ANY(@ids::uuid[]);

-- name: FindOrderByNumber :one
SELECT id::text AS id FROM tezroq.orders WHERE organization_id= @organization_id AND store_id= @store_id AND number= @number;

-- What a message to the buyer says about an order.
-- name: GetOrderNotice :one
SELECT number,contact,coalesce(recipient_name,'')::text AS recipient_name,coalesce(recipient_phone,'')::text AS recipient_phone
FROM tezroq.orders WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id;

-- name: GetOrderLocation :one
SELECT location FROM tezroq.order_history
WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id ORDER BY version DESC LIMIT 1;

-- name: LockCurrentHold :one
SELECT expires_at FROM tezroq.reservations WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id AND status='active' FOR UPDATE;

-- name: ExtendCurrentHold :execrows
UPDATE tezroq.reservations SET expires_at= @deadline::timestamptz
WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id AND status='active'
 AND expires_at< @deadline::timestamptz AND @deadline::timestamptz > clock_timestamp();

-- name: ExpireOrderHold :one
SELECT tezroq.expire_order_hold(@organization_id::uuid,@store_id::uuid,@hold::uuid)::bool;
