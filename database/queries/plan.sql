-- A metric without a row is off.
-- name: GetPlanGate :one
SELECT coalesce((SELECT r.mode FROM tezroq.plan_rollout r WHERE r.metric= @metric),'off')::text AS mode,
 tezroq.store_frozen(@organization_id::uuid,@store_id::uuid)::bool AS frozen;

-- The value -1 replaces NULL: the metric or the store is unknown.
-- name: GetPlanCapacity :one
WITH clock AS MATERIALIZED (SELECT clock_timestamp() AS moment)
SELECT coalesce(tezroq.plan_limit(@metric::text,c.moment),-1)::bigint AS cap,
 coalesce(tezroq.plan_used(@metric::text,c.moment,sqlc.narg(source)::uuid),-1)::bigint AS used,
 m.monthly,((tezroq.plan_month(c.moment)+interval '1 month') AT TIME ZONE 'Asia/Tashkent')::timestamptz AS reset_at
FROM clock c JOIN tezroq.plan_metrics m ON m.code= @metric::text;

-- started_at has a meaning only if started is true.
-- name: GetOrderGrace :one
WITH clock AS MATERIALIZED (SELECT clock_timestamp() AS moment)
SELECT g.extra::bigint AS extra,(g.started_at IS NOT NULL)::bool AS started,coalesce(g.started_at,'epoch')::timestamptz AS started_at,
 coalesce(c.moment>=coalesce(g.started_at,CASE WHEN @shadow::bool THEN g.over_at END)+interval '24 hours',false)::bool AS ended
FROM clock c CROSS JOIN LATERAL tezroq.plan_order_grace(c.moment) g;

-- name: StartOrderGrace :exec
SELECT tezroq.start_order_grace();

-- name: NotePlanRefusal :exec
SELECT tezroq.note_plan_refusal(@metric::text);

-- The plan without an end has no access_until, so ends_at is NULL and the value
-- of access_until has no meaning.
-- name: GetCurrentPlan :one
SELECT n.code,v.version,n.name_uz,n.name_ru,v.price_minor,v.currency,g.starts_at,g.ends_at,
 coalesce(tezroq.plan_access_until(g.plan_code,g.ends_at,g.expiry_grace),'epoch')::timestamptz AS access_until,
 coalesce(clock_timestamp()>=g.ends_at,false)::bool AS expired
FROM tezroq.plan_versions v JOIN tezroq.plans n ON n.code=v.plan_code
JOIN LATERAL tezroq.store_plan(clock_timestamp()) AS p ON p.plan_code=v.plan_code AND p.plan_version=v.version
LEFT JOIN tezroq.store_plan_grants g ON g.id=p.grant_id
 AND g.organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND g.store_id=nullif(current_setting('app.store_id',true),'')::uuid;

-- The value -1 replaces NULL. The images of one product have no total.
-- name: ListPlanUsage :many
WITH clock AS MATERIALIZED (SELECT clock_timestamp() AS moment)
SELECT m.code AS metric,coalesce(tezroq.plan_limit(m.code,c.moment),-1)::bigint AS cap,
 CASE WHEN m.code IN ('product_images','import_job_rows') THEN 0 ELSE coalesce(tezroq.plan_used(m.code,c.moment),-1) END::bigint AS used,
 (m.code IN ('product_images','import_job_rows'))::bool AS each,m.monthly,
 coalesce((SELECT r.mode='enforce' FROM tezroq.plan_rollout r WHERE r.metric=m.code),false)::bool AS enforced,
 ((tezroq.plan_month(c.moment)+interval '1 month') AT TIME ZONE 'Asia/Tashkent')::timestamptz AS reset_at
FROM clock c CROSS JOIN tezroq.plan_metrics m WHERE m.kind='limit' ORDER BY m.code;

-- The last published version of each plan.
-- name: ListPublishedPlans :many
SELECT v.plan_code AS code,v.version,p.name_uz,p.name_ru,v.price_minor,v.currency,
 (SELECT jsonb_object_agg(e.metric,coalesce(to_jsonb(e.amount),to_jsonb(e.enabled))) FROM tezroq.plan_entitlements e
  WHERE e.plan_code=v.plan_code AND e.plan_version=v.version)::jsonb AS limits
FROM tezroq.plans p JOIN tezroq.plan_versions v ON v.plan_code=p.code
WHERE v.published_at IS NOT NULL
 AND NOT EXISTS(SELECT FROM tezroq.plan_versions n WHERE n.plan_code=v.plan_code AND n.version>v.version AND n.published_at IS NOT NULL)
ORDER BY p.rank;

-- name: ListPlanRequests :many
SELECT id::text AS id,plan_code,plan_version,status,contact_kind,contact,note,version,created_at,closed_at FROM tezroq.plan_requests
WHERE organization_id= @organization_id AND store_id= @store_id ORDER BY created_at DESC,id DESC LIMIT 50;

-- name: FindPlanRequest :one
SELECT id::text AS id,request_digest FROM tezroq.plan_requests
WHERE organization_id= @organization_id AND store_id= @store_id AND request_key= @request_key;

-- name: CountPlanRequests :one
SELECT count(*) FILTER (WHERE created_at>clock_timestamp()-interval '1 day') AS recent,
 count(*) FILTER (WHERE closed_at IS NULL) AS open FROM tezroq.plan_requests
WHERE organization_id= @organization_id AND store_id= @store_id;

-- name: CreatePlanRequest :one
INSERT INTO tezroq.plan_requests(organization_id,store_id,plan_code,plan_version,requester_id,contact_kind,contact,contact_verified,note,
 consent_version,request_key,request_digest)
VALUES (@organization_id,@store_id,@plan_code,@plan_version,@requester_id,@contact_kind,@contact,@contact_verified,@note,
 @consent_version,@request_key,@request_digest) RETURNING id::text;

-- name: CancelPlanRequest :one
SELECT tezroq.cancel_plan_request(@id::uuid,@version::bigint)::text AS outcome;

-- name: IsPlanOperator :one
SELECT tezroq.plan_operator()::bool AS allowed;

-- The empty outcome means that the store is unknown.
-- name: ChangeStorePlan :one
SELECT coalesce(tezroq.platform_plan_change(@store_id::uuid,@operation::text,@change::jsonb,sqlc.narg(key)::text,sqlc.narg(digest)::bytea),'')::text AS outcome;

-- name: GetPlatformPlan :one
SELECT tezroq.platform_store_plan(@store_id::uuid,sqlc.narg(at)::timestamptz)::jsonb AS plan;

-- name: GetPlanCatalog :one
SELECT tezroq.platform_plan_catalog()::jsonb AS catalog;

-- name: ChangePlanDraft :one
SELECT tezroq.platform_plan_draft(@plan_code::text,sqlc.narg(revision)::text,sqlc.narg(price_minor)::bigint,@limits::jsonb,@publish::bool)::text AS outcome;

-- The answer is NULL if the cursor is unknown.
-- name: ListPlatformPlanRequests :one
SELECT tezroq.platform_plan_requests(@state::text,sqlc.narg(first_day)::date,sqlc.narg(last_day)::date,sqlc.narg(after_id)::uuid,@page::int)::jsonb AS requests;

-- name: GetPlatformPlanRequest :one
SELECT tezroq.platform_plan_request(@id::uuid)::jsonb AS request;

-- name: GetPlanStats :one
SELECT tezroq.platform_plan_stats()::jsonb AS stats;

-- name: GetPlanHealth :one
SELECT drift::bigint AS drift,refusals::bigint AS refusals,open_requests::bigint AS open_requests FROM tezroq.plan_health();

-- name: ListPlanNoticeStores :many
SELECT organization_id::uuid AS organization_id,store_id::uuid AS store_id FROM tezroq.plan_notice_stores();

-- name: NotePlanState :one
SELECT tezroq.note_plan_state(@organization_id::uuid,@store_id::uuid)::int AS added;

-- name: ExpirePlanContacts :one
SELECT tezroq.expire_plan_contacts()::bigint AS cleared;

-- The answer has no row if the notice is not true any more. A field that the
-- kind does not use has a zero value.
-- name: GetPlanNotice :many
SELECT kind::text AS kind,store_name::text AS store_name,coalesce(plan_uz,'')::text AS plan_uz,coalesce(plan_ru,'')::text AS plan_ru,level::int AS level,
 coalesce(metric,'')::text AS metric,coalesce(used,0)::bigint AS used,coalesce(amount,0)::bigint AS amount,coalesce(extra,0)::bigint AS extra,
 coalesce(ends_at,'epoch')::timestamptz AS ends_at,coalesce(access_until,'epoch')::timestamptz AS access_until
FROM tezroq.plan_notice(@event_id::uuid);

-- name: ListPlanNoticeTargets :many
SELECT user_id::uuid AS user_id,locale::text AS locale,channel::text AS channel,address::text AS address,chat_id::bigint AS chat_id
FROM tezroq.plan_notice_targets(@event_id::uuid);

-- name: CountImportRows :exec
SELECT tezroq.count_import_rows(gen_random_uuid(),@added::bigint);
