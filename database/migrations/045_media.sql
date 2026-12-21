-- +goose Up
ALTER TABLE tezroq.media ADD COLUMN uploading_until timestamptz;
COMMENT ON COLUMN tezroq.media.uploading_until IS 'Exclusive completion lease, longer than the object upload timeout';
GRANT UPDATE(uploading_until) ON tezroq.media TO tezroq_api;
ALTER POLICY cleanup ON tezroq.media USING (expires_at <= now() AND (uploading_until IS NULL OR uploading_until <= now()));
-- +goose Down
ALTER POLICY cleanup ON tezroq.media USING (expires_at <= now());
ALTER TABLE tezroq.media DROP COLUMN uploading_until;
