-- name: ClaimStoreCreation :exec
INSERT INTO tezroq.store_creations(user_id,organization_id,store_id,request_digest)
VALUES (@user_id,@organization_id,@store_id,@request_digest);

-- A retry works only while the account can still open the store.
-- name: FindStoreCreation :one
SELECT c.organization_id::text AS organization_id,c.store_id::text AS store_id FROM tezroq.store_creations c
JOIN tezroq.memberships m ON (m.organization_id,m.store_id,m.user_id)=(c.organization_id,c.store_id,c.user_id)
WHERE c.user_id= @user_id AND c.request_digest= @request_digest AND m.blocked_at IS NULL;

-- A store counts if the account opened it or has the owner role in it, also when blocked.
-- name: MayOwnStore :one
SELECT (u.max_owned_stores>(SELECT count(*) FROM (
 SELECT c.store_id FROM tezroq.store_creations c WHERE c.user_id= @user_id AND c.store_id<> @store_id
 UNION SELECT m.store_id FROM tezroq.memberships m WHERE m.user_id= @user_id AND m.role='owner' AND m.store_id<> @store_id
) owned))::bool AS allowed FROM tezroq.users u WHERE u.id= @user_id;

-- name: FindOwnedStore :one
SELECT m.organization_id::text AS organization_id,m.store_id::text AS store_id FROM tezroq.memberships m
LEFT JOIN tezroq.store_creations c ON (c.organization_id,c.store_id,c.user_id)=(m.organization_id,m.store_id,m.user_id)
WHERE m.user_id= @user_id AND m.role='owner' AND m.blocked_at IS NULL ORDER BY c.created_at,m.store_id LIMIT 1;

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
