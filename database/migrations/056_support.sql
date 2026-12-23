-- +goose Up
-- Platform admins work across stores. Only the migration role adds or removes them.
CREATE TABLE tezroq.platform_admins (
 user_id uuid PRIMARY KEY REFERENCES tezroq.users,
 created_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz
);
REVOKE ALL ON tezroq.platform_admins FROM PUBLIC,tezroq_api,tezroq_worker;
ALTER TABLE tezroq.platform_admins ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY definer ON tezroq.platform_admins TO tezroq_migrate USING (true);

-- +goose StatementBegin
CREATE FUNCTION tezroq.add_platform_admin(address text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO tezroq.users(email) VALUES (lower(address)) ON CONFLICT (email) DO NOTHING;
 INSERT INTO tezroq.platform_admins(user_id) SELECT id FROM tezroq.users WHERE email=lower(address)
 ON CONFLICT (user_id) DO UPDATE SET revoked_at=NULL;
$$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE FUNCTION tezroq.remove_platform_admin(address text) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 UPDATE tezroq.platform_admins SET revoked_at=now()
 WHERE revoked_at IS NULL AND user_id=(SELECT id FROM tezroq.users WHERE email=lower(address));
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.add_platform_admin,tezroq.remove_platform_admin FROM PUBLIC,tezroq_api,tezroq_worker;

-- True when the authenticated actor of this transaction is a platform admin.
CREATE FUNCTION tezroq.platform_actor() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS (SELECT FROM tezroq.platform_admins
 WHERE user_id=nullif(current_setting('app.actor_id',true),'')::uuid AND revoked_at IS NULL)
$$;
REVOKE ALL ON FUNCTION tezroq.platform_actor FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.platform_actor TO tezroq_api;

ALTER TABLE tezroq.stores ADD COLUMN created_at timestamptz,
 ADD COLUMN suspended_at timestamptz,
 ADD COLUMN suspended_reason text,
 ADD CONSTRAINT suspension CHECK ((suspended_at IS NULL)=(suspended_reason IS NULL)
  AND (suspended_reason IS NULL OR length(suspended_reason) BETWEEN 1 AND 500)) NOT VALID;
ALTER TABLE tezroq.stores VALIDATE CONSTRAINT suspension;
COMMENT ON COLUMN tezroq.stores.created_at IS 'NULL when the audit log does not contain the creation';
COMMENT ON COLUMN tezroq.stores.suspended_at IS 'Set by a platform admin. The store then takes no orders and no seller changes';
-- The audit log knows when a seller created an older store.
ALTER TABLE tezroq.stores NO FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.audit_log NO FORCE ROW LEVEL SECURITY;
UPDATE tezroq.stores s SET created_at=a.created_at FROM (
 SELECT organization_id,store_id,min(created_at) AS created_at FROM tezroq.audit_log
 WHERE resource='stores' AND action='INSERT' GROUP BY 1,2
) a WHERE (a.organization_id,a.store_id)=(s.organization_id,s.id);
ALTER TABLE tezroq.audit_log FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.stores FORCE ROW LEVEL SECURITY;
ALTER TABLE tezroq.stores ALTER COLUMN created_at SET DEFAULT now();
CREATE OR REPLACE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.stores
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('name','slug','locale','time_zone','currency',
 'product_limit','monthly_product_limit','suspended_at','suspended_reason');

-- Temporary owner access of a platform admin. It is not a membership.
CREATE TABLE tezroq.support_access (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES tezroq.platform_admins,
 opened_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '1 hour',
 closed_at timestamptz,
 PRIMARY KEY (organization_id,store_id,id),
 FOREIGN KEY (organization_id,store_id) REFERENCES tezroq.stores,
 CHECK (expires_at>opened_at),
 -- An admin has access to one store at a time.
 EXCLUDE USING btree (user_id WITH =) WHERE (closed_at IS NULL)
);
REVOKE ALL ON tezroq.support_access FROM PUBLIC,tezroq_api,tezroq_worker;
ALTER TABLE tezroq.support_access ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY definer ON tezroq.support_access TO tezroq_migrate USING (true);
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.support_access
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('user_id','expires_at','closed_at');

-- The end of the open access, or NULL. Every seller request reads it again.
CREATE FUNCTION tezroq.support_until(org uuid, shop uuid, usr uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT s.expires_at FROM tezroq.support_access s JOIN tezroq.platform_admins a USING(user_id)
 WHERE s.organization_id=org AND s.store_id=shop AND s.user_id=usr
 AND s.closed_at IS NULL AND s.expires_at>statement_timestamp() AND a.revoked_at IS NULL
$$;

-- The audit trigger writes to the tenant of the row, so set and restore the tenant context.
-- +goose StatementBegin
CREATE FUNCTION tezroq.close_support() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 actor uuid := nullif(current_setting('app.actor_id',true),'')::uuid;
 old_org text := coalesce(current_setting('app.organization_id',true),'');
 old_store text := coalesce(current_setting('app.store_id',true),'');
 s record;
BEGIN
 SELECT organization_id,store_id,id INTO s FROM tezroq.support_access
 WHERE user_id=actor AND closed_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM set_config('app.organization_id',s.organization_id::text,true),set_config('app.store_id',s.store_id::text,true);
 UPDATE tezroq.support_access SET closed_at=least(clock_timestamp(),expires_at)
 WHERE organization_id=s.organization_id AND store_id=s.store_id AND id=s.id;
 PERFORM set_config('app.organization_id',old_org,true),set_config('app.store_id',old_store,true);
END
$$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE FUNCTION tezroq.open_support(shop uuid, OUT org uuid, OUT until timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
 actor uuid := nullif(current_setting('app.actor_id',true),'')::uuid;
 old_org text := coalesce(current_setting('app.organization_id',true),'');
 old_store text := coalesce(current_setting('app.store_id',true),'');
BEGIN
 -- The row lock serializes parallel requests of one admin.
 PERFORM FROM tezroq.platform_admins WHERE user_id=actor AND revoked_at IS NULL FOR UPDATE;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT organization_id INTO org FROM tezroq.stores WHERE id=shop;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM tezroq.close_support();
 PERFORM set_config('app.organization_id',org::text,true),set_config('app.store_id',shop::text,true);
 INSERT INTO tezroq.support_access(organization_id,store_id,user_id) VALUES (org,shop,actor)
 RETURNING expires_at INTO until;
 PERFORM set_config('app.organization_id',old_org,true),set_config('app.store_id',old_store,true);
END
$$;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.move_customer_history(actor uuid, request_key text, src uuid, dst uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
 org uuid := current_setting('app.organization_id')::uuid;
 shop uuid := current_setting('app.store_id')::uuid;
 moved bigint;
BEGIN
 PERFORM FROM tezroq.memberships WHERE organization_id=org AND store_id=shop
 AND user_id=actor AND blocked_at IS NULL AND role='owner' FOR SHARE;
 IF NOT FOUND AND tezroq.support_until(org,shop,actor) IS NULL THEN
   RAISE insufficient_privilege;
 END IF;
 IF src IS NULL OR dst IS NULL OR src=dst OR nullif(btrim(request_key),'') IS NULL THEN
   RAISE invalid_parameter_value;
 END IF;
 UPDATE tezroq.customer_orders SET customer_id=dst
 WHERE organization_id=org AND store_id=shop AND customer_id=src;
 GET DIAGNOSTICS moved = ROW_COUNT;
 IF moved>0 THEN
   INSERT INTO tezroq.audit_log(organization_id,store_id,actor_id,request_id,action,resource,resource_id,diff)
   VALUES(org,shop,actor,request_key,'UPDATE','customer_orders',dst,
          jsonb_build_object('before',src,'after',dst,'orders',moved));
 END IF;
 RETURN moved;
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.support_until,tezroq.open_support,tezroq.close_support FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.support_until,tezroq.open_support,tezroq.close_support TO tezroq_api;

-- +goose Down
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION tezroq.move_customer_history(actor uuid, request_key text, src uuid, dst uuid)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
 org uuid := current_setting('app.organization_id')::uuid;
 shop uuid := current_setting('app.store_id')::uuid;
 moved bigint;
BEGIN
 IF NOT EXISTS (SELECT FROM tezroq.memberships WHERE organization_id=org AND store_id=shop
                AND user_id=actor AND blocked_at IS NULL AND role='owner' FOR SHARE) THEN
   RAISE insufficient_privilege;
 END IF;
 IF src IS NULL OR dst IS NULL OR src=dst OR nullif(btrim(request_key),'') IS NULL THEN
   RAISE invalid_parameter_value;
 END IF;
 UPDATE tezroq.customer_orders SET customer_id=dst
 WHERE organization_id=org AND store_id=shop AND customer_id=src;
 GET DIAGNOSTICS moved = ROW_COUNT;
 IF moved>0 THEN
   INSERT INTO tezroq.audit_log(organization_id,store_id,actor_id,request_id,action,resource,resource_id,diff)
   VALUES(org,shop,actor,request_key,'UPDATE','customer_orders',dst,
          jsonb_build_object('before',src,'after',dst,'orders',moved));
 END IF;
 RETURN moved;
END $$;
-- +goose StatementEnd
DROP FUNCTION tezroq.open_support,tezroq.close_support,tezroq.support_until,tezroq.platform_actor,
 tezroq.add_platform_admin,tezroq.remove_platform_admin;
DROP TABLE tezroq.support_access,tezroq.platform_admins;
CREATE OR REPLACE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.stores
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('name','slug','locale','time_zone','currency');
ALTER TABLE tezroq.stores DROP CONSTRAINT suspension,
 DROP COLUMN suspended_reason, DROP COLUMN suspended_at, DROP COLUMN created_at;
