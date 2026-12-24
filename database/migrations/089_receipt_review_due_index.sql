-- +goose NO TRANSACTION
-- +goose Up
CREATE INDEX CONCURRENTLY IF NOT EXISTS receipt_review_due_idx ON tezroq.payment_attempts(review_due_at,id) WHERE status='pending_review' AND method='transfer' AND review_overdue_at IS NULL AND review_due_at IS NOT NULL;
-- +goose Down
DROP INDEX CONCURRENTLY IF EXISTS tezroq.receipt_review_due_idx;
