-- +goose Up
CREATE TABLE tezroq.notification_preferences (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, user_id uuid NOT NULL,
 locale text NOT NULL DEFAULT 'uz-Latn' CHECK(locale IN ('uz-Latn','ru')),
 telegram boolean NOT NULL DEFAULT false, email boolean NOT NULL DEFAULT false,
 chat_id bigint CHECK(chat_id > 0),
 PRIMARY KEY (organization_id,store_id,user_id),
 FOREIGN KEY (organization_id,store_id,user_id) REFERENCES tezroq.memberships ON DELETE CASCADE
);
REVOKE ALL ON tezroq.notification_preferences FROM tezroq_api,tezroq_worker;
-- Only a trusted account link may populate chat_id.
GRANT SELECT, INSERT(organization_id,store_id,user_id,locale,telegram,email),
 UPDATE(locale,telegram,email) ON tezroq.notification_preferences TO tezroq_api;
ALTER TABLE tezroq.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.notification_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY preferences ON tezroq.notification_preferences USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid AND
 (current_user IN ('tezroq_migrate','tezroq_worker') OR user_id=nullif(current_setting('app.actor_id',true),'')::uuid)
);

CREATE VIEW tezroq.notification_targets WITH (security_barrier=true) AS
 SELECT p.organization_id,p.store_id,p.user_id,p.locale,p.telegram,p.chat_id,
 CASE WHEN p.email THEN u.email END AS address
 FROM tezroq.notification_preferences p JOIN tezroq.memberships m USING(organization_id,store_id,user_id)
 JOIN tezroq.users u ON u.id=p.user_id
 WHERE m.blocked_at IS NULL AND m.role IN ('owner','admin');
REVOKE ALL ON tezroq.notification_targets FROM tezroq_api,tezroq_worker;
GRANT SELECT ON tezroq.notification_targets TO tezroq_worker;

CREATE TABLE tezroq.deliveries_log (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, event_id uuid NOT NULL,
 user_id uuid NOT NULL REFERENCES tezroq.users,
 channel text NOT NULL CHECK(channel IN ('telegram','email')),
 panel_message text, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(organization_id,store_id,event_id,user_id,channel),
 FOREIGN KEY(organization_id,store_id,event_id) REFERENCES tezroq.outbox(organization_id,store_id,id)
);
REVOKE ALL ON tezroq.deliveries_log FROM tezroq_api,tezroq_worker;
GRANT SELECT,INSERT ON tezroq.deliveries_log TO tezroq_worker;
GRANT SELECT ON tezroq.deliveries_log TO tezroq_api;
ALTER TABLE tezroq.deliveries_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.deliveries_log FORCE ROW LEVEL SECURITY;
CREATE POLICY worker_delivery ON tezroq.deliveries_log TO tezroq_worker USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid
);
CREATE POLICY panel ON tezroq.deliveries_log FOR SELECT TO tezroq_api USING (
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid AND
 panel_message IS NOT NULL AND
 user_id=nullif(current_setting('app.actor_id',true),'')::uuid AND EXISTS (
 SELECT FROM tezroq.memberships m WHERE m.organization_id=deliveries_log.organization_id
 AND m.store_id=deliveries_log.store_id AND m.user_id=deliveries_log.user_id
 AND m.blocked_at IS NULL AND m.role IN ('owner','admin'))
);
-- +goose Down
DROP VIEW tezroq.notification_targets;
DROP TABLE tezroq.deliveries_log,tezroq.notification_preferences;
