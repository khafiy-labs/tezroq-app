-- name: AddStoreSetup :exec
INSERT INTO tezroq.store_setups(organization_id,store_id,answers) VALUES (@organization_id,@store_id,@answers);

-- name: GetStoreSetup :one
SELECT version,answers,completed_at FROM tezroq.store_setups
WHERE organization_id= @organization_id AND store_id= @store_id;

-- Two devices that edit one version meet here, and the second one changes nothing.
-- name: SaveStoreSetup :execrows
UPDATE tezroq.store_setups SET version=version+1,answers= @answers
WHERE organization_id= @organization_id AND store_id= @store_id AND version= @version AND completed_at IS NULL;

-- name: FinishStoreSetup :execrows
UPDATE tezroq.store_setups SET completed_at=clock_timestamp()
WHERE organization_id= @organization_id AND store_id= @store_id AND version= @version AND completed_at IS NULL;
