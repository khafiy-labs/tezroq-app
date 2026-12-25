-- name: CountPendingUploads :one
SELECT count(*) FROM tezroq.media
WHERE organization_id= @organization_id AND store_id= @store_id AND owner_id= @owner_id AND expires_at>clock_timestamp();

-- name: ReserveUpload :one
INSERT INTO tezroq.media(organization_id,store_id,owner_id) VALUES (@organization_id,@store_id,@owner_id) RETURNING id::text;

-- name: ReserveLeasedUpload :one
INSERT INTO tezroq.media(organization_id,store_id,owner_id,purpose,bytes,expires_at,uploading_until)
VALUES (@organization_id,@store_id,@owner_id,'receipt',@bytes::bigint,clock_timestamp()+interval '1 hour',clock_timestamp()+interval '2 minutes')
RETURNING id::text,uploading_until::timestamptz AS lease;

-- name: LockUpload :one
SELECT (mime IS NOT NULL)::bool AS ready,coalesce(uploading_until>clock_timestamp(),false)::bool AS busy FROM tezroq.media
WHERE id= @id AND (expires_at IS NULL OR expires_at>clock_timestamp()) FOR UPDATE;

-- name: LeaseUpload :one
UPDATE tezroq.media SET uploading_until=clock_timestamp()+interval '2 minutes',bytes=NULL WHERE id= @id
RETURNING uploading_until::timestamptz AS lease;

-- name: ReleaseUpload :exec
UPDATE tezroq.media SET uploading_until=NULL,bytes=NULL WHERE id= @id AND uploading_until= @lease::timestamptz;

-- The size of the checked file takes its place before the file is stored.
-- name: ReserveUploadBytes :execrows
UPDATE tezroq.media SET bytes= @bytes::bigint
WHERE id= @id AND uploading_until= @lease::timestamptz AND uploading_until>clock_timestamp() AND expires_at>clock_timestamp();

-- The image stays temporary until a business record uses it.
-- name: FinishUpload :execrows
UPDATE tezroq.media SET expires_at=clock_timestamp()+interval '1 day',mime= @mime::text,width= @width::int,height= @height::int,uploading_until=NULL
WHERE id= @id AND uploading_until= @lease::timestamptz AND uploading_until>clock_timestamp() AND expires_at>clock_timestamp();

-- name: KeepUpload :execrows
UPDATE tezroq.media SET expires_at=NULL,mime= @mime::text,width= @width::int,height= @height::int,uploading_until=NULL
WHERE id= @id AND uploading_until= @lease::timestamptz AND uploading_until>clock_timestamp();

-- name: DropUpload :exec
UPDATE tezroq.media SET expires_at=clock_timestamp(),uploading_until=NULL WHERE id= @id AND expires_at IS NOT NULL;

-- name: AttachUpload :execrows
UPDATE tezroq.media SET expires_at=NULL
WHERE organization_id= @organization_id AND store_id= @store_id AND id= @id AND owner_id= @owner_id AND mime IS NOT NULL
AND (expires_at IS NULL OR expires_at>clock_timestamp());

-- name: TakeExpiredMedia :one
SELECT x.k::text AS key FROM (SELECT tezroq.take_expired_media() AS k) x WHERE x.k IS NOT NULL;
