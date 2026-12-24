-- name: AuditPaymentRefusal :exec
SELECT tezroq.audit_refusal(@operation::text,@reason::text,@target::uuid);
