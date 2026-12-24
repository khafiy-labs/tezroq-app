-- name: ClaimStoreCreation :one
INSERT INTO tezroq.store_creations(user_id,organization_id,store_id,request_digest)
VALUES (@user_id,gen_random_uuid(),gen_random_uuid(),@request_digest) ON CONFLICT (user_id) DO NOTHING
RETURNING organization_id::text,store_id::text;

-- A retry works only while the account can still open the store.
-- name: FindStoreCreation :one
SELECT c.organization_id::text AS organization_id,c.store_id::text AS store_id FROM tezroq.store_creations c
JOIN tezroq.memberships m ON (m.organization_id,m.store_id,m.user_id)=(c.organization_id,c.store_id,c.user_id)
WHERE c.user_id= @user_id AND c.request_digest= @request_digest AND m.blocked_at IS NULL;

-- An employee works in the store of the employer. A blocked owner still owns the store.
-- name: UserHasStore :one
SELECT EXISTS (SELECT FROM tezroq.memberships WHERE user_id= @user_id AND (blocked_at IS NULL OR role='owner'));

-- name: NewID :one
SELECT gen_random_uuid()::text;

-- name: CreateOrganization :exec
INSERT INTO tezroq.organizations(id,name) VALUES (@id,@name);

-- name: CreateStore :exec
INSERT INTO tezroq.stores(organization_id,id,name) VALUES (@organization_id,@id,@name);

-- name: CreateDefaultBranch :exec
INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES (@organization_id,@store_id,@id,'Asosiy filial');

-- name: CreateDefaultWarehouse :exec
INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,name,is_default)
VALUES (@organization_id,@store_id,@branch_id,'Asosiy ombor',true);

-- name: CreateMembership :exec
INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES (@organization_id,@store_id,@user_id,@role);
