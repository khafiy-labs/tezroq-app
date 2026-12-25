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
