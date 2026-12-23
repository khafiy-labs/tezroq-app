-- +goose Up
ALTER TABLE tezroq.categories ADD media_id uuid,
 ADD CONSTRAINT category_media FOREIGN KEY(organization_id,store_id,media_id) REFERENCES tezroq.media;
COMMENT ON COLUMN tezroq.categories.media_id IS 'Optional image of the category';
GRANT UPDATE(media_id) ON tezroq.categories TO tezroq_api;

-- +goose Down
ALTER TABLE tezroq.categories DROP media_id;
