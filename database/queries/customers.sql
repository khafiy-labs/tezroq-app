-- Profiles belong to the organization. Every query shows only customers with an
-- order in the store. A list starts after the cursor. The first page uses the
-- zero UUID.

-- name: GetBuyerTelegram :one
SELECT telegram_id FROM tezroq.buyers WHERE organization_id= @organization_id AND store_id= @store_id AND customer_id= @customer_id::uuid;

-- name: IsStoreCustomer :one
SELECT EXISTS (SELECT FROM tezroq.customers c WHERE c.organization_id= @organization_id AND c.id= @id AND EXISTS
 (SELECT FROM tezroq.customer_orders h WHERE h.organization_id=c.organization_id AND h.store_id= @store_id AND h.customer_id=c.id));

-- The answer never contains the Telegram ID or the other people who receive the
-- orders. The saved flag repeats the rule of customer.Load.
-- name: GetCustomer :one
SELECT c.id::text AS id,c.display_name,c.source,c.tags,
 ARRAY(SELECT x.value FROM tezroq.customer_channels x WHERE x.organization_id=c.organization_id AND x.customer_id=c.id ORDER BY x.kind,x.value)::text[] AS contacts,
 coalesce((SELECT s.granted FROM tezroq.consents s WHERE s.organization_id=c.organization_id AND s.customer_id=c.id AND s.purpose='marketing' ORDER BY s.recorded_at DESC LIMIT 1),false)::bool AS marketing,
 coalesce((SELECT json_agg(json_build_object('phone',x.value,'verified',x.verified_at IS NOT NULL) ORDER BY x.value) FROM tezroq.customer_channels x
 WHERE x.organization_id=c.organization_id AND x.customer_id=c.id AND x.kind='phone'),'[]')::json AS phones,
 coalesce((SELECT json_agg(json_build_object('address',a.address,'zone',a.zone) ORDER BY a.used_at DESC,a.id) FROM tezroq.addresses a
 WHERE a.organization_id=c.organization_id AND a.customer_id=c.id),'[]')::json AS addresses,
 (SELECT json_build_object('username',b.username) FROM tezroq.buyers b WHERE b.organization_id=c.organization_id AND b.store_id= @store_id::uuid AND b.customer_id=c.id)::json AS telegram,
 (EXISTS (SELECT FROM tezroq.buyers b WHERE b.organization_id=c.organization_id AND b.store_id= @store_id::uuid AND b.customer_id=c.id)
 AND coalesce((SELECT s.granted FROM tezroq.consents s WHERE s.organization_id=c.organization_id AND s.customer_id=c.id AND s.purpose='checkout_profile' ORDER BY s.recorded_at DESC LIMIT 1),false))::bool AS saved
FROM tezroq.customers c WHERE c.organization_id= @organization_id AND c.id= @id AND EXISTS
 (SELECT FROM tezroq.customer_orders h WHERE h.organization_id=c.organization_id AND h.store_id= @store_id::uuid AND h.customer_id=c.id);

-- name: ListCustomers :many
SELECT c.id::text AS id,c.display_name,
 (SELECT count(*) FROM tezroq.customer_orders h JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.id)=(h.organization_id,h.store_id,h.order_id)
 WHERE h.organization_id=c.organization_id AND h.store_id= @store_id::uuid AND h.customer_id=c.id AND o.status<>'cancelled')::bigint AS orders_count,
 (SELECT max(h.created_at) FROM tezroq.customer_orders h WHERE h.organization_id=c.organization_id AND h.store_id= @store_id::uuid AND h.customer_id=c.id)::timestamptz AS last_order_at
FROM tezroq.customers c WHERE c.organization_id= @organization_id AND c.id> @cursor::uuid AND EXISTS
 (SELECT FROM tezroq.customer_orders h WHERE h.organization_id=c.organization_id AND h.store_id= @store_id::uuid AND h.customer_id=c.id)
AND (strpos(lower(c.display_name),lower(@search::text))>0 OR EXISTS
 (SELECT FROM tezroq.customer_channels x WHERE x.organization_id=c.organization_id AND x.customer_id=c.id AND x.value= @search::text))
ORDER BY c.id LIMIT @page_size;

-- Only customers with a marketing consent.
-- name: ListMarketingCustomers :many
SELECT c.id::text AS id,ARRAY(SELECT x.value FROM tezroq.customer_channels x WHERE x.organization_id=c.organization_id AND x.customer_id=c.id ORDER BY x.kind,x.value)::text[] AS contacts
FROM tezroq.customers c WHERE c.organization_id= @organization_id AND c.id> @cursor::uuid AND EXISTS
 (SELECT FROM tezroq.customer_orders h WHERE h.organization_id=c.organization_id AND h.store_id= @store_id AND h.customer_id=c.id)
AND (SELECT s.granted FROM tezroq.consents s WHERE s.organization_id=c.organization_id AND s.customer_id=c.id AND s.purpose='marketing' ORDER BY s.recorded_at DESC LIMIT 1)
ORDER BY c.id LIMIT @page_size;

-- name: ListCustomerOrders :many
SELECT o.id::text AS id,o.number AS order_number,o.status,o.currency,o.total::text AS amount_minor,h.created_at
FROM tezroq.customer_orders h JOIN tezroq.orders o ON (o.organization_id,o.store_id,o.id)=(h.organization_id,h.store_id,h.order_id)
WHERE h.organization_id= @organization_id AND h.store_id= @store_id AND h.customer_id= @customer_id AND o.id> @cursor::uuid
AND (@branches::uuid[] IS NULL OR o.branch_id=ANY(@branches::uuid[]))
ORDER BY o.id LIMIT @page_size;

-- name: ListDeliveries :many
SELECT o.id::text AS id,o.number AS order_number,coalesce(f.status,o.status)::text AS status,made.created_at,CASE WHEN f.status IS NULL OR f.status IN ('assigned','on_road') THEN coalesce(h.address,'') ELSE '' END::text AS address,CASE WHEN f.status IS NULL OR f.status IN ('assigned','on_road') THEN coalesce(o.recipient_name,'') ELSE '' END::text AS name,
 CASE WHEN f.status IS NULL OR f.status IN ('assigned','on_road') THEN o.contact ELSE '' END::text AS contact,coalesce(o.recipient_phone,'')::text AS recipient_phone,
 coalesce(nullif(u.name,''),u.email,'')::text AS courier,(h.assignee IS NOT DISTINCT FROM @user_id::uuid)::bool AS mine
FROM tezroq.orders o
JOIN LATERAL (SELECT x.assignee,x.address FROM tezroq.order_history x WHERE x.organization_id=o.organization_id AND x.store_id=o.store_id AND x.order_id=o.id ORDER BY x.version DESC LIMIT 1) h ON true
JOIN tezroq.order_history made ON (made.organization_id,made.store_id,made.order_id,made.version)=(o.organization_id,o.store_id,o.id,1)
LEFT JOIN tezroq.users u ON u.id=h.assignee
LEFT JOIN tezroq.courier_fulfillments f ON (f.organization_id,f.store_id,f.order_id)=(o.organization_id,o.store_id,o.id)
WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.recipient_phone IS NOT NULL AND (o.status NOT IN ('completed','cancelled') OR o.status='cancelled' AND f.status IN ('failed','returning')) AND (f.status IS NULL OR f.status NOT IN ('returned','cancelled')) AND o.id> @cursor::uuid
AND (@everyone::bool OR h.assignee= @user_id::uuid) AND (@branches::uuid[] IS NULL OR o.branch_id=ANY(@branches::uuid[]))
ORDER BY o.id LIMIT @page_size;
