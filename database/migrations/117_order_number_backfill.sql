-- +goose NO TRANSACTION
-- +goose Up
-- Each store has its own transactions, so new orders wait only for their store.
-- The tenant context opens the row-level security of one store at a time. The
-- counter commits before the update: a checkout that waits for the counter can
-- hold stock that the owner of an order row needs. A repeated run continues.
-- +goose StatementBegin
DO $$
DECLARE shop record;
BEGIN
 FOR shop IN SELECT s.organization_id,s.id FROM tezroq.stores s ORDER BY s.organization_id,s.id LOOP
  PERFORM set_config('app.organization_id',shop.organization_id::text,true),set_config('app.store_id',shop.id::text,true);
  INSERT INTO tezroq.order_counters(organization_id,store_id,last)
  SELECT shop.organization_id,shop.id,1000+count(*) FROM tezroq.orders o
  WHERE o.organization_id=shop.organization_id AND o.store_id=shop.id AND o.number IS NULL HAVING count(*)>0
  ON CONFLICT DO NOTHING;
  COMMIT;
  PERFORM set_config('app.organization_id',shop.organization_id::text,true),set_config('app.store_id',shop.id::text,true);
  UPDATE tezroq.orders o SET number=n.number FROM (
   SELECT x.id,1000+row_number() OVER (ORDER BY h.created_at NULLS FIRST,x.id) AS number FROM tezroq.orders x
   LEFT JOIN tezroq.order_history h ON (h.organization_id,h.store_id,h.order_id,h.version)=(x.organization_id,x.store_id,x.id,1)
   WHERE x.organization_id=shop.organization_id AND x.store_id=shop.id AND x.number IS NULL
  ) n WHERE o.organization_id=shop.organization_id AND o.store_id=shop.id AND o.id=n.id;
  COMMIT;
 END LOOP;
END $$;
-- +goose StatementEnd
CREATE UNIQUE INDEX CONCURRENTLY order_number ON tezroq.orders(organization_id,store_id,number);
ALTER TABLE tezroq.orders ADD CONSTRAINT order_numbered CHECK(number IS NOT NULL) NOT VALID;
ALTER TABLE tezroq.orders VALIDATE CONSTRAINT order_numbered;
ALTER TABLE tezroq.orders ALTER COLUMN number SET NOT NULL;
ALTER TABLE tezroq.orders DROP CONSTRAINT order_numbered;

-- +goose Down
ALTER TABLE tezroq.orders ALTER COLUMN number DROP NOT NULL;
DROP INDEX CONCURRENTLY tezroq.order_number;
