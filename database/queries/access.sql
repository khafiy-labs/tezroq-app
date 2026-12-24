-- name: RoleExists :one
SELECT EXISTS (SELECT FROM tezroq.roles WHERE code= @role);

-- name: RoleHasBranchScope :one
SELECT EXISTS (SELECT FROM tezroq.role_permissions WHERE role= @role AND scope='branch');

-- name: HasSupportAccess :one
SELECT (tezroq.support_until(@organization_id::uuid,@store_id::uuid,@user_id::uuid) IS NOT NULL)::bool AS open;

-- name: GetMemberRole :one
SELECT role FROM tezroq.memberships
WHERE organization_id= @organization_id AND store_id= @store_id AND user_id= @user_id AND blocked_at IS NULL;

-- name: ListRolePermissions :many
SELECT permission,scope FROM tezroq.role_permissions WHERE role= @role;

-- name: ListMemberBranches :many
SELECT branch_id::text FROM tezroq.member_scopes
WHERE organization_id= @organization_id AND store_id= @store_id AND user_id= @user_id;
