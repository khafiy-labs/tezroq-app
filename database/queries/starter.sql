-- The starter categories that the store received, also the deleted ones.
-- name: GetStarterState :one
SELECT ARRAY(SELECT s.key FROM tezroq.starter_categories s
  WHERE s.organization_id= @organization_id AND s.store_id= @store_id ORDER BY s.key)::text[] AS keys,
 EXISTS(SELECT FROM tezroq.categories c WHERE c.organization_id= @organization_id AND c.store_id= @store_id)::bool AS filled;

-- Starter categories of another business type that the seller did not change. The
-- lock waits for a parallel edit or a parallel new product.
-- name: LockUntouchedStarters :many
SELECT c.id FROM tezroq.categories c JOIN tezroq.starter_categories s
 ON (s.organization_id,s.store_id,s.category_id)=(c.organization_id,c.store_id,c.id)
WHERE c.organization_id= @organization_id AND c.store_id= @store_id AND s.key<>ALL(@keep::text[])
 AND c.name IN (s.name_uz,s.name_ru) AND c.parent_id IS NULL AND c.media_id IS NULL
ORDER BY c.id FOR UPDATE OF c;

-- This statement has a new snapshot after the wait of LockUntouchedStarters. A
-- product keeps the category in each status, also in the archive.
-- name: DeleteEmptyStarters :many
WITH empty AS (
 SELECT s.key,c.id FROM tezroq.categories c JOIN tezroq.starter_categories s
  ON (s.organization_id,s.store_id,s.category_id)=(c.organization_id,c.store_id,c.id)
 WHERE c.organization_id= @organization_id AND c.store_id= @store_id AND c.id=ANY(@ids::uuid[])
  AND NOT EXISTS(SELECT FROM tezroq.products p WHERE (p.organization_id,p.store_id,p.category_id)=(c.organization_id,c.store_id,c.id))
  AND NOT EXISTS(SELECT FROM tezroq.categories i WHERE (i.organization_id,i.store_id,i.parent_id)=(c.organization_id,c.store_id,c.id))
), gone AS (
 DELETE FROM tezroq.categories c USING empty e WHERE c.organization_id= @organization_id AND c.store_id= @store_id AND c.id=e.id
)
SELECT key FROM empty;

-- The server deleted these categories, so it can create them again later.
-- name: ForgetStarters :exec
DELETE FROM tezroq.starter_categories
WHERE organization_id= @organization_id AND store_id= @store_id AND key=ANY(@keys::text[]) AND category_id IS NULL;

-- The primary key permits each starter category one time in a store. A category
-- of the seller with the same name also stops the copy.
-- name: AddStarter :exec
WITH fresh AS (SELECT gen_random_uuid() AS id),
added AS (
 INSERT INTO tezroq.starter_categories(organization_id,store_id,key,category_id,position,name_uz,name_ru)
 SELECT @organization_id::uuid,@store_id::uuid,@key::text,f.id,@position::int,@name_uz::text,@name_ru::text FROM fresh f
 WHERE NOT EXISTS(SELECT FROM tezroq.categories c WHERE c.organization_id= @organization_id AND c.store_id= @store_id
  AND lower(btrim(c.name)) IN (lower(@name_uz::text),lower(@name_ru::text)))
 ON CONFLICT DO NOTHING RETURNING category_id,name_uz,name_ru
)
INSERT INTO tezroq.categories(organization_id,store_id,id,name)
SELECT s.organization_id,s.id,a.category_id,CASE coalesce(nullif(@locale::text,''),s.locale) WHEN 'ru' THEN a.name_ru ELSE a.name_uz END
FROM added a CROSS JOIN tezroq.stores s WHERE s.organization_id= @organization_id AND s.id= @store_id;
