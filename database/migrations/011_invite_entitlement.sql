-- +goose Up
-- Inherits stores' tenant policy and column-restricted UPDATE grants.
ALTER TABLE tezroq.stores ADD COLUMN staff_invite_entitled boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN tezroq.stores.staff_invite_entitled IS 'Plan grant for new staff invitations. Included in the original plan.';

-- +goose Down
ALTER TABLE tezroq.stores DROP COLUMN staff_invite_entitled;
