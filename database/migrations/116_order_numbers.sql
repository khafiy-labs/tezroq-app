-- +goose Up
-- People see this number in place of the ID. The first order of a store is 1001.
CREATE TABLE tezroq.order_counters (
 organization_id uuid NOT NULL,
 store_id uuid NOT NULL,
 last bigint NOT NULL CHECK(last>1000),
 PRIMARY KEY(organization_id,store_id),
 FOREIGN KEY(organization_id,store_id) REFERENCES tezroq.stores
);
COMMENT ON TABLE tezroq.order_counters IS 'Last order number of each store. Only the trigger of the orders writes it';
COMMENT ON COLUMN tezroq.order_counters.last IS 'The transaction of a new order holds the row until its end, so a rollback leaves no gap';
REVOKE ALL ON tezroq.order_counters FROM PUBLIC,tezroq_api,tezroq_worker;
ALTER TABLE tezroq.order_counters ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY definer ON tezroq.order_counters TO tezroq_migrate USING(true);

ALTER TABLE tezroq.orders ADD COLUMN number bigint;
COMMENT ON COLUMN tezroq.orders.number IS 'Number of the order in its store. The trigger assigns it, and it never changes';

-- A trigger also numbers an order of the previous API version. It ignores a
-- number from the caller. In a store without a counter, the numbers below the
-- new one stay free for the older orders, which 117 fills. The count needs the
-- tenant context, and the policy of the orders refuses an API insert without it.
-- +goose StatementBegin
CREATE FUNCTION tezroq.assign_order_number() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE tezroq.order_counters c SET last=c.last+1
 WHERE c.organization_id=NEW.organization_id AND c.store_id=NEW.store_id RETURNING c.last INTO NEW.number;
 IF NOT FOUND THEN
  INSERT INTO tezroq.order_counters AS c(organization_id,store_id,last)
  SELECT NEW.organization_id,NEW.store_id,1001+count(*) FROM tezroq.orders o
  WHERE o.organization_id=NEW.organization_id AND o.store_id=NEW.store_id AND o.number IS NULL
  ON CONFLICT(organization_id,store_id) DO UPDATE SET last=c.last+1 RETURNING c.last INTO NEW.number;
 END IF;
 RETURN NEW;
END $$;
-- +goose StatementEnd
REVOKE ALL ON FUNCTION tezroq.assign_order_number FROM PUBLIC,tezroq_api,tezroq_worker;
CREATE TRIGGER number BEFORE INSERT ON tezroq.orders FOR EACH ROW EXECUTE FUNCTION tezroq.assign_order_number();

-- +goose Down
DROP TRIGGER number ON tezroq.orders;
DROP FUNCTION tezroq.assign_order_number;
ALTER TABLE tezroq.orders DROP COLUMN number;
DROP TABLE tezroq.order_counters;
