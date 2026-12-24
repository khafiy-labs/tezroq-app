-- +goose Up
-- Creation requests are not bots and never contain a token.
CREATE TABLE tezroq.managed_bot_requests (
 organization_id uuid NOT NULL, store_id uuid NOT NULL, owner_id uuid NOT NULL REFERENCES tezroq.users,
 id uuid NOT NULL DEFAULT gen_random_uuid(), manager_id bigint NOT NULL CHECK(manager_id>0),
 request_id integer NOT NULL CHECK(request_id>0),
 link_digest bytea NOT NULL CHECK(octet_length(link_digest)=32),
 proof_digest bytea NOT NULL CHECK(octet_length(proof_digest)=32),
 suggested_name text NOT NULL CHECK(length(suggested_name) BETWEEN 1 AND 64),
 suggested_username text NOT NULL CHECK(suggested_username ~ '^[A-Za-z0-9_]{2,29}[Bb][Oo][Tt]$'),
 state text NOT NULL DEFAULT 'awaiting' CHECK(state IN ('awaiting','ready','candidate','connected','cancelled')),
 issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '15 minutes',
 sender_id bigint, verified_at timestamptz,
 candidate_id bigint, candidate_username text,
 PRIMARY KEY(organization_id,store_id), UNIQUE(id), UNIQUE(manager_id,request_id),
 UNIQUE(link_digest), UNIQUE(proof_digest), UNIQUE(manager_id,candidate_id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores,
 CHECK((sender_id IS NULL)=(verified_at IS NULL)),
 CHECK((candidate_id IS NULL)=(candidate_username IS NULL)),
 CHECK(sender_id IS NULL OR sender_id>0),
 CHECK(candidate_id IS NULL OR candidate_id>0)
);
ALTER TABLE tezroq.managed_bot_requests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
REVOKE ALL ON tezroq.managed_bot_requests FROM PUBLIC,tezroq_api,tezroq_worker;
GRANT SELECT,INSERT,UPDATE,DELETE ON tezroq.managed_bot_requests TO tezroq_api;
CREATE POLICY tenant ON tezroq.managed_bot_requests TO tezroq_api USING(
 organization_id=nullif(current_setting('app.organization_id',true),'')::uuid AND
 store_id=nullif(current_setting('app.store_id',true),'')::uuid);
CREATE POLICY manager ON tezroq.managed_bot_requests TO tezroq_migrate USING(true);
-- Only authenticated web-actor actions are audited; no proof, token or raw
-- Telegram payload enters the audit history.
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON tezroq.managed_bot_requests
 FOR EACH ROW EXECUTE FUNCTION tezroq.record_change('state','expires_at');

-- Return no seller/store data from an unauthenticated deep link.
-- +goose StatementBegin
CREATE FUNCTION tezroq.managed_link_exists(m bigint,d bytea) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM tezroq.managed_bot_requests WHERE manager_id=m AND link_digest=d
 AND state='awaiting' AND expires_at>clock_timestamp())
$$;
-- +goose StatementEnd
-- A distinct administrative proof is required; a forwarded link alone binds nobody.
-- +goose StatementBegin
CREATE FUNCTION tezroq.managed_prove(m bigint,d bytea,u bigint)
RETURNS TABLE(request_id integer,suggested_name text,suggested_username text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF u<=0 OR m<=0 THEN RETURN; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('managed/'||m||'/'||u,0));
 RETURN QUERY UPDATE tezroq.managed_bot_requests r SET
   sender_id=u,verified_at=coalesce(r.verified_at,clock_timestamp()),state='ready'
 WHERE r.manager_id=m AND r.proof_digest=d AND r.expires_at>clock_timestamp()
 AND (r.state='awaiting' OR r.state='ready' AND r.sender_id=u)
 AND NOT EXISTS(SELECT 1 FROM tezroq.managed_bot_requests a WHERE a.manager_id=m
 AND a.sender_id=u AND a.id<>r.id AND a.state IN ('ready','candidate')
 AND a.expires_at>clock_timestamp())
 RETURNING r.request_id,r.suggested_name,r.suggested_username;
END
$$;
-- +goose StatementEnd
-- The current Bot API does not include request_id in ManagedBotCreated.
-- Require the authenticated private sender, exact requested username,
-- issuance chronology, and an optional echoed request_id when supplied.
-- The seller must still explicitly confirm the candidate in the web panel.
-- +goose StatementBegin
CREATE FUNCTION tezroq.managed_candidate(m bigint,u bigint,b bigint,n text,t bigint,rid integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE found_row uuid;
BEGIN
 IF m<=0 OR u<=0 OR b<=0 OR b=m OR t<=0 OR to_timestamp(t)>clock_timestamp()+interval '1 minute'
 THEN RETURN false; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('managed/'||m||'/'||u,0));
 SELECT r.id INTO found_row FROM tezroq.managed_bot_requests r WHERE r.manager_id=m
 AND r.sender_id=u AND lower(r.suggested_username)=lower(n)
 AND r.expires_at>clock_timestamp() AND to_timestamp(t)>=date_trunc('second',r.verified_at)
 AND (rid=0 OR r.request_id=rid)
 AND (r.state='ready' OR r.state='candidate' AND r.candidate_id=b)
 FOR UPDATE;
 IF found_row IS NULL THEN RETURN false; END IF;
 UPDATE tezroq.managed_bot_requests SET state='candidate',candidate_id=b,candidate_username=n
 WHERE id=found_row AND state='ready';
 RETURN true;
EXCEPTION WHEN unique_violation THEN RETURN false;
END
$$;
-- +goose StatementEnd
-- A generic manager update is not proof of creation. If it reports a
-- different creator for a pending candidate, fail closed; it must never
-- replace or disconnect a bot that has already been connected.
-- +goose StatementBegin
CREATE FUNCTION tezroq.managed_invalidate(m bigint,b bigint,u bigint) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE tezroq.managed_bot_requests SET state='cancelled'
 WHERE manager_id=m AND candidate_id=b AND sender_id<>u AND state='candidate'
 AND m>0 AND b>0 AND u>0
$$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.managed_link_exists(bigint,bytea),tezroq.managed_prove(bigint,bytea,bigint),tezroq.managed_candidate(bigint,bigint,bigint,text,bigint,integer),tezroq.managed_invalidate(bigint,bigint,bigint) FROM PUBLIC,tezroq_worker;
GRANT EXECUTE ON FUNCTION tezroq.managed_link_exists(bigint,bytea),tezroq.managed_prove(bigint,bytea,bigint),tezroq.managed_candidate(bigint,bigint,bigint,text,bigint,integer),tezroq.managed_invalidate(bigint,bigint,bigint) TO tezroq_api;
-- +goose Down
-- +goose StatementBegin
DO $$ BEGIN
 IF EXISTS(SELECT FROM tezroq.managed_bot_requests) THEN RAISE EXCEPTION 'managed bot requests exist; roll forward'; END IF;
END $$;
-- +goose StatementEnd
DROP FUNCTION tezroq.managed_invalidate(bigint,bigint,bigint);
DROP FUNCTION tezroq.managed_candidate(bigint,bigint,bigint,text,bigint,integer);
DROP FUNCTION tezroq.managed_prove(bigint,bytea,bigint);
DROP FUNCTION tezroq.managed_link_exists(bigint,bytea);
DROP TABLE tezroq.managed_bot_requests;
