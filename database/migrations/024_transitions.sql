-- +goose NO TRANSACTION
-- +goose Up
ALTER TABLE tezroq.reservations DROP CONSTRAINT reservations_status_check,
 ADD CONSTRAINT reservations_status_check CHECK(status IN ('active','confirmed','released','consumed')) NOT VALID;
ALTER TABLE tezroq.reservations VALIDATE CONSTRAINT reservations_status_check;
GRANT UPDATE(status) ON tezroq.orders,tezroq.reservations TO tezroq_api;
-- Each revision retains the assigned employee and any internal note for that event.
ALTER TABLE tezroq.order_history
 ADD previous_status text,
 ADD assignee uuid,
 ADD internal_note text,
 ADD refund_required boolean NOT NULL DEFAULT false,
 ADD transition_key text,
 ADD transition_hash bytea,
 ADD CONSTRAINT history_assignee FOREIGN KEY(organization_id,store_id,assignee) REFERENCES tezroq.memberships(organization_id,store_id,user_id) NOT VALID;
ALTER TABLE tezroq.order_history VALIDATE CONSTRAINT history_assignee;
CREATE UNIQUE INDEX CONCURRENTLY history_transition
 ON tezroq.order_history(organization_id,store_id,actor_id,transition_key);
ALTER TABLE tezroq.order_history ADD CONSTRAINT history_transition UNIQUE USING INDEX history_transition;
-- +goose Down
-- Irreversible: restore from backup or roll forward.
-- +goose StatementBegin
DO $$ BEGIN RAISE EXCEPTION 'irreversible migration'; END $$;
-- +goose StatementEnd
