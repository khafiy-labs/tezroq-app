-- sqlc reads this file instead of migration 043, because it does not support
-- the rename of a function.
CREATE FUNCTION tezroq.take_expired_media() RETURNS text LANGUAGE sql AS $$ SELECT ''::text $$;
CREATE FUNCTION tezroq.find_invitation(bytea,text)
RETURNS TABLE(organization_id uuid,store_id uuid,id uuid)
LANGUAGE sql AS $$ SELECT NULL::uuid,NULL::uuid,NULL::uuid $$;
