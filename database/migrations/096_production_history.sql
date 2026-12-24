-- +goose Up
ALTER TABLE tezroq.chat_messages ADD COLUMN inquiry_requested_date date;
ALTER TABLE tezroq.chat_messages ADD CONSTRAINT inquiry_date_only CHECK(inquiry_requested_date IS NULL OR inquiry_key IS NOT NULL) NOT VALID;
ALTER TABLE tezroq.chat_messages VALIDATE CONSTRAINT inquiry_date_only;
CREATE TABLE tezroq.production_task_history (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, task_id uuid NOT NULL,
 version integer NOT NULL CHECK(version>0),
 status text NOT NULL CHECK(status IN ('queued','active','review','ready')),
 actor_id uuid REFERENCES tezroq.users, reason text, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 legacy_snapshot boolean NOT NULL DEFAULT false,
 PRIMARY KEY(organization_id,store_id,task_id,version),
 FOREIGN KEY(organization_id,store_id,task_id) REFERENCES tezroq.production_tasks,
 CHECK(legacy_snapshot OR actor_id IS NOT NULL)
);
-- Preserve only the known latest state of older jobs. Do not reconstruct unknown history.
ALTER TABLE tezroq.production_tasks NO FORCE ROW LEVEL SECURITY;
INSERT INTO tezroq.production_task_history(organization_id,store_id,task_id,version,status,reason,created_at,legacy_snapshot)
 SELECT organization_id,store_id,id,version,status,reason,updated_at,true FROM tezroq.production_tasks;
ALTER TABLE tezroq.production_tasks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON tezroq.production_task_history FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.production_task_history TO tezroq_api;
ALTER TABLE tezroq.production_task_history ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.production_task_history USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND store_id=nullif(current_setting('app.store_id',true),'')::uuid
);

-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.production_task_history,tezroq.chat_messages IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.production_task_history NO FORCE ROW LEVEL SECURITY;
 ALTER TABLE tezroq.chat_messages NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.production_task_history WHERE NOT legacy_snapshot) OR EXISTS(SELECT FROM tezroq.chat_messages WHERE inquiry_requested_date IS NOT NULL) THEN
  RAISE EXCEPTION 'production history or requested dates exist; roll forward';
 END IF;
 DROP TABLE tezroq.production_task_history;
 ALTER TABLE tezroq.chat_messages DROP CONSTRAINT inquiry_date_only,DROP COLUMN inquiry_requested_date;
 ALTER TABLE tezroq.chat_messages FORCE ROW LEVEL SECURITY;
END $$;
-- +goose StatementEnd
