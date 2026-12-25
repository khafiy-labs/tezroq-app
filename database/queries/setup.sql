-- name: AddStoreSetup :exec
INSERT INTO tezroq.store_setups(organization_id,store_id,answers) VALUES (@organization_id,@store_id,@answers);

-- name: GetStoreSetup :one
SELECT version,answers,completed_at,launched_at FROM tezroq.store_setups
WHERE organization_id= @organization_id AND store_id= @store_id;

-- Two devices that edit one version meet here, and the second one changes nothing.
-- name: SaveStoreSetup :execrows
UPDATE tezroq.store_setups SET version=version+1,answers= @answers
WHERE organization_id= @organization_id AND store_id= @store_id AND version= @version AND (completed_at IS NULL OR launched_at IS NULL);

-- name: FinishStoreSetup :execrows
UPDATE tezroq.store_setups SET completed_at=clock_timestamp()
WHERE organization_id= @organization_id AND store_id= @store_id AND version= @version AND completed_at IS NULL;

-- What the opening flow needs apart from the sale. The product is the one that
-- the owner continues with: a published one first, then the oldest draft.
-- name: GetOpeningFacts :one
SELECT EXISTS (SELECT FROM tezroq.store_onboarding o WHERE o.organization_id= @organization_id AND o.store_id= @store_id AND o.address_at IS NOT NULL)::bool AS address_set,
 coalesce((SELECT p.id::text FROM tezroq.products p WHERE p.organization_id= @organization_id AND p.store_id= @store_id AND p.status<>'archived'
  ORDER BY p.status='published' DESC,p.created_at,p.id LIMIT 1),'')::text AS product_id;

-- A draft without a store belongs to the account, and each other one to its store.
-- name: GetOpeningDraft :one
SELECT creation_key::text AS creation_key,sections FROM tezroq.opening_drafts
WHERE (sqlc.narg(store_id)::uuid IS NULL AND store_id IS NULL AND user_id= @user_id)
 OR (organization_id=sqlc.narg(organization_id)::uuid AND store_id=sqlc.narg(store_id)::uuid);

-- name: AddOpeningDraft :exec
INSERT INTO tezroq.opening_drafts(user_id,organization_id,store_id) VALUES (@user_id,sqlc.narg(organization_id),sqlc.narg(store_id))
ON CONFLICT DO NOTHING;

-- name: LockOpeningDraft :one
SELECT id::text AS id,sections FROM tezroq.opening_drafts
WHERE (sqlc.narg(store_id)::uuid IS NULL AND store_id IS NULL AND user_id= @user_id)
 OR (organization_id=sqlc.narg(organization_id)::uuid AND store_id=sqlc.narg(store_id)::uuid) FOR UPDATE;

-- name: SaveOpeningDraft :execrows
UPDATE tezroq.opening_drafts SET sections=jsonb_set(sections,ARRAY[@section::text],@content::jsonb),updated_at=now() WHERE id= @id;

-- The launch waits for this lock, and then it deletes the draft.
-- name: HoldOpenSetup :one
SELECT version FROM tezroq.store_setups
WHERE organization_id= @organization_id AND store_id= @store_id AND launched_at IS NULL FOR SHARE;

-- The product that a request with the key of the draft created.
-- name: FindRequestedProduct :one
SELECT p.id::text AS id FROM tezroq.product_requests r JOIN tezroq.products p ON (p.organization_id,p.store_id,p.id)=(r.organization_id,r.store_id,r.product_id)
WHERE r.organization_id= @organization_id AND r.store_id= @store_id AND r.key= @key AND p.status<>'archived' LIMIT 1;
