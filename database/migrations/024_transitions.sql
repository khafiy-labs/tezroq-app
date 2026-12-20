-- +goose Up
ALTER TABLE tezroq.reservations DROP CONSTRAINT reservations_status_check,
 ADD CHECK(status IN ('active','confirmed','released','consumed'));
GRANT UPDATE(status) ON tezroq.orders,tezroq.reservations TO tezroq_api;
-- Each revision retains the assigned employee and any internal note for that event.
ALTER TABLE tezroq.order_history
 ADD previous_status text,
 ADD assignee uuid,
 ADD internal_note text,
 ADD refund_required boolean NOT NULL DEFAULT false,
 ADD transition_key text,
 ADD transition_hash bytea,
 ADD UNIQUE(organization_id,store_id,actor_id,transition_key),
 ADD FOREIGN KEY(organization_id,store_id,assignee) REFERENCES tezroq.memberships(organization_id,store_id,user_id);
-- +goose Down
ALTER TABLE tezroq.order_history DROP previous_status,DROP assignee,DROP internal_note,
 DROP refund_required,DROP transition_key,DROP transition_hash;
REVOKE UPDATE(status) ON tezroq.orders,tezroq.reservations FROM tezroq_api;
ALTER TABLE tezroq.reservations DROP CONSTRAINT reservations_status_check,
 ADD CHECK(status IN ('active','confirmed','released'));
