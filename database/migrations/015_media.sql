-- +goose Up
INSERT INTO tezroq.permissions VALUES ('media.write','Rasm yuklash');
INSERT INTO tezroq.role_permissions VALUES ('owner','media.write','store'), ('admin','media.write','store');

CREATE TABLE tezroq.media (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL REFERENCES tezroq.users,
 expires_at timestamptz DEFAULT now() + interval '1 day',
 mime text,
 width integer,
 height integer,
 PRIMARY KEY (organization_id,store_id,id),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores
);
CREATE INDEX media_expiry ON tezroq.media(expires_at) WHERE expires_at IS NOT NULL;
REVOKE ALL ON tezroq.media FROM PUBLIC,tezroq_worker,tezroq_api;
GRANT SELECT, INSERT, UPDATE(mime,width,height,expires_at), DELETE ON tezroq.media TO tezroq_api;
ALTER TABLE tezroq.media ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.media FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.media USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid AND
 owner_id=nullif(current_setting('app.actor_id',true),'')::uuid
);
CREATE POLICY expired_read ON tezroq.media FOR SELECT TO tezroq_api USING (
 current_setting('app.media_cleanup',true)='on' AND expires_at <= now()
);
CREATE POLICY expired_delete ON tezroq.media FOR DELETE TO tezroq_api USING (
 current_setting('app.media_cleanup',true)='on' AND expires_at <= now()
);
-- +goose Down
DROP TABLE tezroq.media;
DELETE FROM tezroq.role_permissions WHERE permission='media.write';
DELETE FROM tezroq.permissions WHERE code='media.write';
