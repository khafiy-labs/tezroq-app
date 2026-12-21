-- +goose Up
ALTER POLICY tenant ON tezroq.carts USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid AND
 (shared OR owner_id=nullif(current_setting('app.actor_id',true),'')::uuid)
);
ALTER TABLE tezroq.member_scopes
 DROP CONSTRAINT member_scopes_organization_id_store_id_branch_id_fkey,
 ADD CONSTRAINT member_scopes_organization_id_store_id_branch_id_fkey
 FOREIGN KEY (organization_id,store_id,branch_id) REFERENCES tezroq.branches ON DELETE RESTRICT NOT VALID;
ALTER TABLE tezroq.member_scopes VALIDATE CONSTRAINT member_scopes_organization_id_store_id_branch_id_fkey;

DROP POLICY expired_read ON tezroq.media;
DROP POLICY expired_delete ON tezroq.media;
CREATE POLICY cleanup ON tezroq.media TO tezroq_migrate USING (expires_at <= now());
CREATE FUNCTION tezroq.take_expired_media() RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
 DELETE FROM tezroq.media WHERE expires_at<=now() AND (organization_id,store_id,id) IN
 (SELECT organization_id,store_id,id FROM tezroq.media WHERE expires_at<=now()
 ORDER BY expires_at LIMIT 1 FOR UPDATE SKIP LOCKED)
 RETURNING organization_id::text||'/'||store_id::text||'/'||id::text
$$;
REVOKE ALL ON FUNCTION tezroq.take_expired_media FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.take_expired_media TO tezroq_api;

ALTER POLICY invitee ON tezroq.invitations TO tezroq_migrate USING (true);
CREATE FUNCTION tezroq.find_invitation(bytea,text)
RETURNS TABLE(organization_id uuid,store_id uuid,id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT i.organization_id,i.store_id,i.id FROM tezroq.invitations i
 WHERE i.token_digest=$1 AND lower(i.email)=lower($2)
 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>now()
$$;
REVOKE ALL ON FUNCTION tezroq.find_invitation FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.find_invitation TO tezroq_api;

ALTER FUNCTION tezroq.merge_customer_history RENAME TO move_customer_history;
REVOKE EXECUTE ON FUNCTION tezroq.move_customer_history FROM tezroq_api;
-- +goose StatementBegin
CREATE FUNCTION tezroq.merge_customer_history(actor uuid, request_key text, src uuid, dst uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
 IF actor IS NULL OR actor IS DISTINCT FROM nullif(current_setting('app.actor_id',true),'')::uuid THEN
   RAISE insufficient_privilege;
 END IF;
 RETURN tezroq.move_customer_history(actor,request_key,src,dst);
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.merge_customer_history FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.merge_customer_history TO tezroq_api;

-- +goose Down
DROP FUNCTION tezroq.merge_customer_history;
ALTER FUNCTION tezroq.move_customer_history RENAME TO merge_customer_history;
GRANT EXECUTE ON FUNCTION tezroq.merge_customer_history TO tezroq_api;
DROP FUNCTION tezroq.find_invitation;
ALTER POLICY invitee ON tezroq.invitations TO PUBLIC USING (
 token_digest=decode(nullif(current_setting('app.invitation',true),''),'hex')
);
DROP FUNCTION tezroq.take_expired_media;
DROP POLICY cleanup ON tezroq.media;
CREATE POLICY expired_read ON tezroq.media FOR SELECT TO tezroq_api USING (
 current_setting('app.media_cleanup',true)='on' AND expires_at <= now()
);
CREATE POLICY expired_delete ON tezroq.media FOR DELETE TO tezroq_api USING (
 current_setting('app.media_cleanup',true)='on' AND expires_at <= now()
);
ALTER TABLE tezroq.member_scopes
 DROP CONSTRAINT member_scopes_organization_id_store_id_branch_id_fkey,
 ADD FOREIGN KEY (organization_id,store_id,branch_id) REFERENCES tezroq.branches ON DELETE CASCADE;
ALTER POLICY tenant ON tezroq.carts USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid AND
 (shared OR owner_id=nullif(current_setting('app.user_id',true),'')::uuid)
);
