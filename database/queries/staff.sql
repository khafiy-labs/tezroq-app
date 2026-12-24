-- name: ListMembers :many
SELECT m.user_id::text AS user_id,coalesce(u.email,'')::text AS email,m.role,
 array(SELECT x.branch_id::text FROM tezroq.member_scopes x WHERE (x.organization_id,x.store_id,x.user_id)=(m.organization_id,m.store_id,m.user_id) ORDER BY x.branch_id)::text[] AS branch_ids,
 (m.blocked_at IS NOT NULL)::bool AS blocked,coalesce(u.name,'')::text AS name
FROM tezroq.memberships m JOIN tezroq.users u ON u.id=m.user_id
WHERE m.organization_id= @organization_id AND m.store_id= @store_id ORDER BY u.email,m.user_id LIMIT 500;

-- name: ListInvitations :many
SELECT id::text,email,role,branch_ids::text[] AS branch_ids,expires_at FROM tezroq.invitations
WHERE organization_id= @organization_id AND store_id= @store_id AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now()
ORDER BY created_at LIMIT 500;

-- name: IsMemberEmail :one
SELECT EXISTS (SELECT FROM tezroq.memberships m JOIN tezroq.users u ON u.id=m.user_id
WHERE m.organization_id= @organization_id AND m.store_id= @store_id AND lower(u.email)=lower(@email::text));

-- An expired invitation no longer blocks a new one.
-- name: RevokeExpiredInvitations :exec
UPDATE tezroq.invitations SET revoked_at=now()
WHERE organization_id= @organization_id AND store_id= @store_id AND lower(email)=lower(@email::text)
AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at<=now();

-- name: CountRecentInvitations :one
SELECT count(*) FROM tezroq.invitations
WHERE organization_id= @organization_id AND store_id= @store_id AND created_at>now()-interval '1 day';

-- name: CreateInvitation :one
INSERT INTO tezroq.invitations(organization_id,store_id,email,role,branch_ids,token_digest,invited_by)
VALUES (@organization_id,@store_id,@email,@role,@branch_ids::uuid[],@token_digest,@invited_by) RETURNING id::text,expires_at;

-- name: LockInvitationRole :one
SELECT role FROM tezroq.invitations
WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id AND accepted_at IS NULL AND revoked_at IS NULL FOR UPDATE;

-- name: RevokeInvitation :exec
UPDATE tezroq.invitations SET revoked_at=now() WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id;

-- name: LockMember :one
SELECT m.user_id::text AS user_id,coalesce(u.email,'')::text AS email,m.role,(m.blocked_at IS NOT NULL)::bool AS blocked
FROM tezroq.memberships m JOIN tezroq.users u ON u.id=m.user_id
WHERE m.organization_id= @organization_id AND m.store_id= @store_id AND m.user_id= @user_id FOR NO KEY UPDATE OF m;

-- An empty value of blocked keeps the state of the member.
-- name: UpdateMember :exec
UPDATE tezroq.memberships SET role= @role,
 blocked_at=CASE sqlc.narg(blocked)::bool WHEN true THEN coalesce(blocked_at,now()) WHEN false THEN NULL ELSE blocked_at END
WHERE organization_id= @organization_id AND store_id= @store_id AND user_id= @user_id;

-- name: ClearMemberBranches :exec
DELETE FROM tezroq.member_scopes WHERE organization_id= @organization_id AND store_id= @store_id AND user_id= @user_id;

-- name: AddMemberBranches :exec
INSERT INTO tezroq.member_scopes(organization_id,store_id,user_id,branch_id)
SELECT @organization_id::uuid,@store_id::uuid,@user_id::uuid,unnest(@branches::uuid[]);

-- name: GetMemberState :one
SELECT m.role,array(SELECT x.branch_id::text FROM tezroq.member_scopes x
 WHERE (x.organization_id,x.store_id,x.user_id)=(m.organization_id,m.store_id,m.user_id) ORDER BY x.branch_id)::text[] AS branch_ids,
 (m.blocked_at IS NOT NULL)::bool AS blocked
FROM tezroq.memberships m WHERE m.organization_id= @organization_id AND m.store_id= @store_id AND m.user_id= @user_id;

-- name: RemoveMember :exec
DELETE FROM tezroq.memberships WHERE organization_id= @organization_id AND store_id= @store_id AND user_id= @user_id;

-- name: FindInvitation :one
SELECT i.organization_id::text AS organization_id,i.store_id::text AS store_id,i.id::text AS id
FROM tezroq.find_invitation(@token_digest::bytea,@email::text) i;

-- name: AcceptInvitation :one
UPDATE tezroq.invitations SET accepted_at=now()
WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id
AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>now()
RETURNING role,branch_ids::text[] AS branch_ids;
