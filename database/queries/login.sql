-- name: LockBuyerSession :one
SELECT external_id,coalesce(bot_id,0)::bigint AS bot,created_at,telegram_name,telegram_username FROM tezroq.sessions
WHERE digest= @digest AND provider='telegram' AND expires_at>now() FOR SHARE;

-- name: CreateBuyerUser :one
INSERT INTO tezroq.users(email) VALUES (NULL) RETURNING id::text;

-- name: ListLinkedProviders :one
SELECT coalesce(array_agg(i.provider ORDER BY i.provider),'{}')::text[] AS providers
FROM tezroq.sessions s JOIN tezroq.identities i ON i.user_id=CASE s.provider
 WHEN 'email' THEN (SELECT u.id FROM tezroq.users u WHERE u.email=s.external_id)
 WHEN 'user' THEN s.external_id::uuid END
WHERE s.digest= @digest AND s.expires_at>now();

-- name: GetIdentityUser :one
SELECT user_id::text FROM tezroq.identities WHERE provider= @provider AND external_id= @external_id;

-- name: AddIdentity :execrows
INSERT INTO tezroq.identities(provider,external_id,user_id) VALUES (@provider,@external_id,@user_id) ON CONFLICT DO NOTHING;

-- name: CreateNamedUser :one
INSERT INTO tezroq.users(name) VALUES (left(@name::text,200)) RETURNING id::text;

-- All sessions of one user share one key, so logout-all ends each of them.
-- name: OpenUserSession :exec
INSERT INTO tezroq.sessions(digest,provider,external_id,expires_at)
SELECT @digest::bytea,CASE WHEN u.email IS NULL THEN 'user' ELSE 'email' END,coalesce(u.email,u.id::text),now()+make_interval(secs=> @idle_seconds::float8)
FROM tezroq.users u WHERE u.id= @user_id;

-- name: SetUserEmail :execrows
UPDATE tezroq.users u SET email= @email::text WHERE u.id= @id AND u.email IS NULL
AND NOT EXISTS (SELECT FROM tezroq.users x WHERE x.email= @email::text);

-- name: MoveUserSessions :exec
UPDATE tezroq.sessions SET provider='email',external_id= @email::text WHERE provider='user' AND external_id= @user_id::text;

-- name: TakeIdentity :execrows
UPDATE tezroq.identities i SET user_id= @user_id::uuid FROM tezroq.users u
WHERE i.provider= @provider::text AND i.external_id= @external_id AND i.user_id= @owner_id::uuid AND u.id=i.user_id AND u.email IS NULL
AND NOT EXISTS (SELECT FROM tezroq.memberships m WHERE m.user_id= @owner_id::uuid)
AND NOT EXISTS (SELECT FROM tezroq.identities x WHERE x.user_id= @user_id::uuid AND x.provider= @provider::text);

-- name: EndUserSessions :exec
UPDATE tezroq.sessions SET expires_at=now() WHERE provider='user' AND external_id= @user_id::text AND expires_at>now();

-- name: RefreshSession :one
UPDATE tezroq.sessions SET digest= @new_digest, expires_at=least(
 now()+CASE provider WHEN 'telegram' THEN interval '1 hour' ELSE make_interval(secs=> @idle_seconds::float8) END,created_at+interval '30 days')
WHERE digest= @digest AND expires_at>now() AND created_at>now()-interval '30 days'
RETURNING ceil(extract(epoch FROM expires_at-now()))::int AS max_age;

-- name: EndSession :execrows
UPDATE tezroq.sessions SET expires_at=now() WHERE digest= @digest AND expires_at>now();

-- Expired rows stay, so nobody can use a proof again. The authorizing session
-- is locked before its siblings end.
-- name: EndAllSessions :execrows
WITH active AS (
 SELECT x.provider,x.external_id,x.bot_id FROM tezroq.sessions x WHERE x.digest= @digest AND x.expires_at>now() FOR UPDATE
) UPDATE tezroq.sessions s SET expires_at=now() FROM active a
WHERE s.provider=a.provider AND s.external_id=a.external_id AND s.bot_id IS NOT DISTINCT FROM a.bot_id AND s.expires_at>now();

-- name: CreateLoginLink :exec
INSERT INTO tezroq.login_links(digest,email) VALUES (@digest,@email);

-- name: OpenEmailSession :execrows
WITH used AS (
 DELETE FROM tezroq.login_links l WHERE l.digest= @link_digest AND l.expires_at>now() RETURNING l.email
) INSERT INTO tezroq.sessions(digest,provider,external_id,expires_at)
SELECT @digest::bytea,'email',lower(used.email),now()+make_interval(secs=> @idle_seconds::float8) FROM used;

-- name: OpenBuyerSession :execrows
INSERT INTO tezroq.sessions(digest,provider,external_id,telegram_proof,bot_id,telegram_name,telegram_username)
VALUES (@digest,'telegram',@external_id,@proof::bytea,nullif(@bot::text,'')::bigint,@name,@username) ON CONFLICT(telegram_proof) DO NOTHING;

-- name: ShareSellerSession :one
SELECT (CASE provider WHEN 'email' THEN external_id ELSE '' END)::text AS email,
 (CASE provider WHEN 'user' THEN external_id ELSE '' END)::text AS user_id, coalesce(organization_id::text,'')::text AS organization_id, coalesce(store_id::text,'')::text AS store_id
FROM tezroq.sessions WHERE digest= @digest AND provider IN ('email','user') AND expires_at>now() FOR SHARE;

-- name: LockSellerSession :one
SELECT (CASE provider WHEN 'email' THEN external_id ELSE '' END)::text AS email,
 (CASE provider WHEN 'user' THEN external_id ELSE '' END)::text AS user_id, coalesce(organization_id::text,'')::text AS organization_id, coalesce(store_id::text,'')::text AS store_id
FROM tezroq.sessions WHERE digest= @digest AND provider IN ('email','user') AND expires_at>now() FOR UPDATE;

-- name: SelectSessionStore :execrows
UPDATE tezroq.sessions SET organization_id= @organization_id::uuid, store_id= @store_id::uuid
WHERE digest= @digest AND provider IN ('email','user') AND expires_at>now();

-- name: FindUserByEmail :one
SELECT id::text FROM tezroq.users WHERE email= @email::text;

-- Two unique indexes cover the email, so a parallel insert can meet either one.
-- name: EnsureEmailUser :exec
INSERT INTO tezroq.users(email) VALUES (@email::text) ON CONFLICT DO NOTHING;

-- name: ReserveSessionUpload :execrows
UPDATE tezroq.sessions SET uploads=uploads+1 WHERE digest= @digest AND uploads<100;

-- name: ReserveSessionOrganization :execrows
UPDATE tezroq.sessions SET organizations=organizations+1 WHERE digest= @digest AND organizations<5;
