-- name: LockKey :exec
SELECT pg_advisory_xact_lock(hashtextextended(@key::text,0));

-- name: TryLockKey :one
SELECT pg_try_advisory_xact_lock(hashtextextended(@key::text,0))::bool AS locked;

-- Many holders can share the key. LockKey waits for all of them.
-- name: ShareKey :exec
SELECT pg_advisory_xact_lock_shared(hashtextextended(@key::text,0));
