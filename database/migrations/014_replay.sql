-- +goose Up
-- +goose StatementBegin
CREATE FUNCTION tezroq.audit_replay(actor uuid, request text, event uuid, job bigint)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    INSERT INTO tezroq.audit_log
        (organization_id,store_id,actor_id,request_id,action,resource,resource_id,diff)
    VALUES (current_setting('app.organization_id')::uuid,current_setting('app.store_id')::uuid,
        actor,request,'UPDATE','event_receipt',event,
        jsonb_build_object('job_id',job,'before','discarded','after','available'));
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.audit_replay(uuid,text,uuid,bigint) FROM PUBLIC, tezroq_api;
GRANT EXECUTE ON FUNCTION tezroq.audit_replay(uuid,text,uuid,bigint) TO tezroq_worker;

-- +goose Down
DROP FUNCTION tezroq.audit_replay(uuid,text,uuid,bigint);
