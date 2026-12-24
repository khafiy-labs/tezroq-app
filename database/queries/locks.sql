-- name: LockKey :exec
SELECT pg_advisory_xact_lock(hashtextextended(@key::text,0));

-- name: TryLockKey :one
SELECT pg_try_advisory_xact_lock(hashtextextended(@key::text,0))::bool AS locked;
