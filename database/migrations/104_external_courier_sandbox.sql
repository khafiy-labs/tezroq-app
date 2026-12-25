-- +goose NO TRANSACTION
-- +goose Up
-- A test claim never represents physical custody, a payment or a real dispatch.
CREATE TABLE tezroq.external_courier_requests (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, order_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(), actor_id uuid NOT NULL REFERENCES tezroq.users,
 request_key text NOT NULL CHECK(length(request_key) BETWEEN 1 AND 128),
 quote_id text NOT NULL CHECK(length(quote_id)=64),
 provider text NOT NULL CHECK(provider IN ('yandex','regional')),
 branch_id uuid NOT NULL,
 quote_minor bigint NOT NULL CHECK(quote_minor>=0), currency text NOT NULL CHECK(currency='UZS'),
 payer text NOT NULL CHECK(payer IN ('seller','recipient')),
 collect_cash boolean NOT NULL,
 expires_at timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'uncertain' CHECK(status IN ('uncertain','booked','not_booked','cancelled')),
 remote_ref text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(organization_id,store_id,id),
 UNIQUE(organization_id,store_id,actor_id,request_key),
 FOREIGN KEY(organization_id,store_id,order_id) REFERENCES tezroq.orders,
 FOREIGN KEY(organization_id,store_id,branch_id) REFERENCES tezroq.branches,
 CHECK((status IN ('booked','cancelled'))=(remote_ref IS NOT NULL)),
 CHECK(remote_ref IS NULL OR remote_ref ~ '^[A-Za-z0-9_-]{1,100}$')
);
CREATE UNIQUE INDEX CONCURRENTLY one_active_external_courier ON tezroq.external_courier_requests(organization_id,store_id,order_id) WHERE status IN ('uncertain','booked');
ALTER TABLE tezroq.external_courier_requests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON tezroq.external_courier_requests FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE(status,remote_ref,updated_at) ON tezroq.external_courier_requests TO tezroq_api;
CREATE POLICY tenant ON tezroq.external_courier_requests USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid
 AND store_id=nullif(current_setting('app.store_id',true),'')::uuid);
-- +goose StatementBegin
CREATE FUNCTION tezroq.protect_external_courier_state() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT ((OLD.status=NEW.status AND OLD.remote_ref IS NOT DISTINCT FROM NEW.remote_ref)
  OR (OLD.status='uncertain' AND NEW.status IN ('booked','not_booked'))
  OR (OLD.status='booked' AND NEW.status='cancelled' AND OLD.remote_ref=NEW.remote_ref)) THEN
  RAISE EXCEPTION 'external claim cannot regress or change identity' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
-- +goose StatementEnd
CREATE TRIGGER protect_status BEFORE UPDATE ON tezroq.external_courier_requests
 FOR EACH ROW EXECUTE FUNCTION tezroq.protect_external_courier_state();
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.external_courier_requests
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('status','provider','quote_minor','payer','collect_cash');
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 LOCK TABLE tezroq.external_courier_requests IN ACCESS EXCLUSIVE MODE;
 ALTER TABLE tezroq.external_courier_requests NO FORCE ROW LEVEL SECURITY;
 IF EXISTS(SELECT FROM tezroq.external_courier_requests) THEN
  RAISE EXCEPTION 'external courier request evidence exists; roll forward';
 END IF;
 DROP TABLE tezroq.external_courier_requests;
 DROP FUNCTION tezroq.protect_external_courier_state();
END $$;
-- +goose StatementEnd
