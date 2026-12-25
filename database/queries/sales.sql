-- The state of a store without a version comes from its settings. A store that
-- never opened since its setup is a draft. An older API can close a live
-- store in its settings, and then the store is paused. A quote store is
-- always closed there.
-- name: GetSalesState :one
SELECT coalesce(x.version,0)::bigint AS version,
 coalesce(p.terms->>'path','direct')::text AS path,coalesce((p.terms->>'consultation')::bool,p.terms IS NULL)::bool AS consultation,v.open::bool AS open,
 CASE WHEN x.state='live' AND NOT v.open AND coalesce(p.terms->>'path','direct')<>'quote' THEN 'paused'
  WHEN x.state IS NOT NULL THEN x.state
  WHEN v.open THEN 'live'
  WHEN EXISTS (SELECT FROM tezroq.store_setups u WHERE u.organization_id=s.organization_id AND u.store_id=s.id)
   AND NOT EXISTS (SELECT FROM tezroq.settings_versions o WHERE o.organization_id=s.organization_id AND o.store_id=s.id
    AND (jsonb_typeof(o.layers->'storefront') IS DISTINCT FROM 'object' OR (o.layers->'storefront'->>'open')::bool)) THEN 'draft'
  ELSE 'paused' END::text AS state
FROM tezroq.stores s
LEFT JOIN LATERAL (SELECT a.version,a.state FROM tezroq.sales_states a
 WHERE a.organization_id=s.organization_id AND a.store_id=s.id ORDER BY a.version DESC LIMIT 1) x ON true
LEFT JOIN LATERAL (SELECT b.terms FROM tezroq.sales_policies b
 WHERE b.organization_id=s.organization_id AND b.store_id=s.id AND b.activated_at IS NOT NULL ORDER BY b.version DESC LIMIT 1) p ON true
CROSS JOIN LATERAL (SELECT coalesce((SELECT CASE WHEN jsonb_typeof(c.layers->'storefront')='object' THEN coalesce((c.layers->'storefront'->>'open')::bool,false) ELSE true END
 FROM tezroq.settings_versions c WHERE c.organization_id=s.organization_id AND c.store_id=s.id ORDER BY c.version DESC LIMIT 1),true) AS open) v
WHERE s.organization_id= @organization_id AND s.id= @store_id;

-- name: AddSalesState :execrows
INSERT INTO tezroq.sales_states(organization_id,store_id,version,state,actor_id)
VALUES (@organization_id,@store_id,@version,@state,@actor_id) ON CONFLICT DO NOTHING;

-- What the store already has. In a draft only a tester can write, so a
-- message to the current bot shows that the path of a question works.
-- name: GetLaunchFacts :one
SELECT (s.suspended_at IS NOT NULL)::bool AS suspended,
 EXISTS (SELECT FROM tezroq.store_setups u WHERE u.organization_id=s.organization_id AND u.store_id=s.id)::bool AS guided,
 EXISTS (SELECT FROM tezroq.store_setups u WHERE u.organization_id=s.organization_id AND u.store_id=s.id AND u.launched_at IS NULL)::bool AS opening,
 EXISTS (SELECT FROM tezroq.store_setups u WHERE u.organization_id=s.organization_id AND u.store_id=s.id AND u.completed_at IS NOT NULL)::bool AS setup_ready,
 EXISTS (SELECT FROM tezroq.store_onboarding o WHERE o.organization_id=s.organization_id AND o.store_id=s.id AND o.address_at IS NOT NULL)::bool AS address_set,
 EXISTS (SELECT FROM tezroq.products p WHERE p.organization_id=s.organization_id AND p.store_id=s.id AND p.status<>'archived')::bool AS any_product,
 (b.bot_id IS NOT NULL)::bool AS has_bot,(b.synced_at IS NOT NULL AND NOT 'webhook'=ANY(b.pending)
  AND (NOT EXISTS (SELECT FROM tezroq.store_setups u WHERE u.organization_id=s.organization_id AND u.store_id=s.id AND u.launched_at IS NULL)
       OR (b.sync_error='' AND NOT 'menu'=ANY(b.pending))))::bool AS bot_connected,
 coalesce(b.sync_error,'')::text AS bot_error,
 EXISTS (SELECT FROM tezroq.bot_test_orders t WHERE t.organization_id=s.organization_id AND t.store_id=s.id)::bool AS order_tested,
 EXISTS (SELECT FROM tezroq.chat_messages m WHERE m.organization_id=s.organization_id AND m.store_id=s.id AND m.bot_id=b.bot_id AND m.direction='in')::bool AS question_received,
 EXISTS (SELECT FROM tezroq.chat_messages m WHERE m.organization_id=s.organization_id AND m.store_id=s.id AND m.bot_id=b.bot_id AND m.direction='out' AND m.status='sent')::bool AS answer_sent
FROM tezroq.stores s LEFT JOIN tezroq.store_bots b ON (b.organization_id,b.store_id)=(s.organization_id,s.id)
WHERE s.organization_id= @organization_id AND s.id= @store_id;

-- What a new question needs from the store. Messages only require the webhook; opening also requires a working menu.
-- name: GetQuestionFacts :one
SELECT (s.suspended_at IS NOT NULL)::bool AS suspended,
 EXISTS (SELECT FROM tezroq.store_setups u WHERE u.organization_id=s.organization_id AND u.store_id=s.id)::bool AS guided,
 (b.bot_id IS NOT NULL)::bool AS has_bot,(b.synced_at IS NOT NULL AND NOT 'webhook'=ANY(b.pending))::bool AS bot_connected,
 coalesce(b.sync_error,'')::text AS bot_error
FROM tezroq.stores s LEFT JOIN tezroq.store_bots b ON (b.organization_id,b.store_id)=(s.organization_id,s.id)
WHERE s.organization_id= @organization_id AND s.id= @store_id;

-- Work that continues when the store takes no new business.
-- name: CountOpenWork :one
SELECT (SELECT count(*) FROM tezroq.orders o WHERE o.organization_id= @organization_id AND o.store_id= @store_id
  AND o.status NOT IN ('completed','cancelled')) AS orders,
 (SELECT count(*) FROM tezroq.orders o WHERE o.organization_id= @organization_id AND o.store_id= @store_id
  AND o.status NOT IN ('completed','cancelled') AND o.recipient_phone IS NOT NULL) AS deliveries,
 (SELECT count(*) FROM tezroq.quotes q JOIN tezroq.quote_versions v ON (v.organization_id,v.store_id,v.quote_id,v.version)=(q.organization_id,q.store_id,q.id,q.version)
  WHERE q.organization_id= @organization_id AND q.store_id= @store_id AND q.status='quoted' AND v.valid_until>clock_timestamp()) AS offers,
 (SELECT count(*) FROM tezroq.chat_conversations c WHERE c.organization_id= @organization_id AND c.store_id= @store_id
  AND c.status='open' AND c.last_seq>0) AS questions;

-- name: GetHiddenSections :one
SELECT coalesce((SELECT p.hidden FROM tezroq.store_panels p WHERE p.organization_id= @organization_id AND p.store_id= @store_id),'{}')::text[] AS hidden;

-- name: SaveHiddenSections :exec
INSERT INTO tezroq.store_panels(organization_id,store_id,hidden) VALUES (@organization_id,@store_id,@hidden::text[])
ON CONFLICT (organization_id,store_id) DO UPDATE SET hidden=EXCLUDED.hidden;

-- name: ShowSection :exec
UPDATE tezroq.store_panels SET hidden=array_remove(hidden,@section::text)
WHERE organization_id= @organization_id AND store_id= @store_id AND @section::text=ANY(hidden);

-- A conversation that the store has not closed continues in each state.
-- name: HasOpenConversation :one
SELECT EXISTS (SELECT FROM tezroq.chat_conversations
 WHERE organization_id= @organization_id AND store_id= @store_id AND telegram_id= @telegram_id AND status='open' AND last_seq>0)::bool AS found;

-- name: ListActivePriceOffers :many
SELECT q.id::text AS id,v.valid_until FROM tezroq.quotes q JOIN tezroq.quote_versions v
 ON (v.organization_id,v.store_id,v.quote_id,v.version)=(q.organization_id,q.store_id,q.id,q.version)
 WHERE q.organization_id= @organization_id AND q.store_id= @store_id AND q.status='quoted'
 AND v.valid_until>clock_timestamp() ORDER BY v.valid_until,q.id;
