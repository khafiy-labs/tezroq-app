-- name: GetExternalOrderFacts :one
SELECT coalesce(o.delivery_zone,'')::text AS zone,o.currency,o.delivery_minor,(o.recipient_phone IS NOT NULL)::bool AS delivery,
 coalesce((SELECT max(h.version) FROM tezroq.order_history h WHERE h.organization_id=o.organization_id AND h.store_id=o.store_id AND h.order_id=o.id),0)::bigint AS version
 FROM tezroq.orders o WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.id= @order_id;

-- name: ExternalNow :one
SELECT clock_timestamp()::timestamptz AS now;

-- name: ActiveExternalCourier :one
SELECT EXISTS(SELECT FROM tezroq.external_courier_requests WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id AND status IN ('uncertain','booked'))::bool AS active;

-- name: GetExternalReplay :one
SELECT id::text AS id,order_id::text AS order_id,provider,quote_id,status,coalesce(remote_ref,'')::text AS remote_ref,quote_minor AS fee_minor,payer,collect_cash
 FROM tezroq.external_courier_requests WHERE organization_id= @organization_id AND store_id= @store_id AND actor_id= @actor_id AND request_key= @request_key;

-- name: InsertExternalClaim :one
INSERT INTO tezroq.external_courier_requests(organization_id,store_id,order_id,actor_id,request_key,quote_id,provider,branch_id,quote_minor,currency,payer,collect_cash,expires_at)
 SELECT @organization_id::uuid,@store_id::uuid,@order_id::uuid,@actor_id::uuid,@request_key::text,@quote_id::text,@provider::text,@branch_id::uuid,@quote_minor::bigint,'UZS',@payer::text,@collect_cash::bool,@expires_at::timestamptz
 WHERE @expires_at::timestamptz > clock_timestamp()
 ON CONFLICT DO NOTHING RETURNING id::text AS id,order_id::text AS order_id,provider,quote_id,status,coalesce(remote_ref,'')::text AS remote_ref,quote_minor AS fee_minor,payer,collect_cash;

-- name: GetExternalClaim :one
SELECT id::text AS id,order_id::text AS order_id,provider,quote_id,status,coalesce(remote_ref,'')::text AS remote_ref,quote_minor AS fee_minor,payer,collect_cash
 FROM tezroq.external_courier_requests WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id AND id= @id FOR UPDATE;

-- name: UpdateExternalClaim :one
UPDATE tezroq.external_courier_requests SET status= @status,remote_ref=nullif(@remote_ref::text,''),updated_at=clock_timestamp()
 WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id AND id= @id
 RETURNING id::text AS id,order_id::text AS order_id,provider,quote_id,status,coalesce(remote_ref,'')::text AS remote_ref,quote_minor AS fee_minor,payer,collect_cash;

-- name: ActiveExternalState :one
SELECT coalesce((SELECT status FROM tezroq.external_courier_requests WHERE organization_id= @organization_id AND store_id= @store_id AND order_id= @order_id AND status IN ('uncertain','booked')),'')::text AS status;
