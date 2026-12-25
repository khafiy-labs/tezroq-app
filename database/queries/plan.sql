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

-- name: NotePlanRefusal :exec
SELECT tezroq.note_plan_refusal(@metric::text);
