-- +goose NO TRANSACTION
-- +goose Up
-- 083/084 have not been released. IF NOT EXISTS also supports a disposable
-- integration database that already applied the earlier pickup index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS pickup_due ON tezroq.pickup_fulfillments(due_at,organization_id,store_id,order_id)
 WHERE handed_at IS NULL AND cancelled_at IS NULL AND overdue_at IS NULL;
CREATE INDEX CONCURRENTLY report_inquiries_day ON tezroq.quotes(organization_id,store_id,created_at,id);
CREATE INDEX CONCURRENTLY report_order_created_day ON tezroq.order_history(organization_id,store_id,created_at,order_id) WHERE version=1;
CREATE INDEX CONCURRENTLY report_completed_day ON tezroq.order_history(organization_id,store_id,created_at,order_id) WHERE status='completed' AND previous_status='ready';
CREATE INDEX CONCURRENTLY report_pickup_handover_day ON tezroq.pickup_fulfillments(organization_id,store_id,handed_at,order_id) WHERE handed_at IS NOT NULL;
-- +goose Down
DROP INDEX CONCURRENTLY tezroq.report_pickup_handover_day;
DROP INDEX CONCURRENTLY tezroq.report_completed_day;
DROP INDEX CONCURRENTLY tezroq.report_order_created_day;
DROP INDEX CONCURRENTLY tezroq.report_inquiries_day;
DROP INDEX CONCURRENTLY tezroq.pickup_due;
