-- Only for a fresh disposable database. Each store adds 1k/3k/5k rows.
BEGIN;
SET LOCAL search_path = tezroq, public;
CREATE TEMP TABLE fixture ON COMMIT DROP AS
SELECT n, md5('org'||n)::uuid org, md5('store'||n)::uuid shop,
 md5('actor'||n)::uuid actor, md5('branch'||n)::uuid branch,
 md5('warehouse'||n)::uuid warehouse, md5('category'||n)::uuid category
FROM generate_series(1,:stores) n;
INSERT INTO users(id,email) SELECT actor,'load'||n||'@example.invalid' FROM fixture;
INSERT INTO organizations(id,name) SELECT org,'Load '||n FROM fixture;
INSERT INTO stores(organization_id,id,name,slug) SELECT org,shop,'Load '||n,'load-'||n FROM fixture;
INSERT INTO branches(organization_id,store_id,id,name) SELECT org,shop,branch,'Main' FROM fixture;
INSERT INTO warehouses(organization_id,store_id,branch_id,id,name,is_default)
 SELECT org,shop,branch,warehouse,'Main',true FROM fixture;
INSERT INTO memberships(organization_id,store_id,user_id,role) SELECT org,shop,actor,'owner' FROM fixture;
INSERT INTO sessions(digest,provider,external_id,organization_id,store_id)
 SELECT sha256(convert_to('fixture'||n,'UTF8')),'email','load'||n||'@example.invalid',org,shop FROM fixture;
INSERT INTO categories(organization_id,store_id,id,name) SELECT org,shop,category,'Goods' FROM fixture;
INSERT INTO products(organization_id,store_id,id,category_id,name,unit,status)
 SELECT org,shop,md5('product'||i)::uuid,category,'Product '||i,'pcs','published'
 FROM fixture CROSS JOIN generate_series(1,1000) i;
INSERT INTO variants(organization_id,store_id,id,product_id,sku,combination)
 SELECT org,shop,md5('variant'||i)::uuid,md5('product'||((i+2)/3))::uuid,'sku-'||i,array['size',(i%3)::text]
 FROM fixture CROSS JOIN generate_series(1,3000) i;
INSERT INTO stock_balances SELECT org,shop,warehouse,md5('variant1')::uuid,10000,0 FROM fixture;
INSERT INTO stock_movements(organization_id,store_id,warehouse_id,variant_id,actor_id,request_key,request_hash,kind,hand_delta,reserved_delta)
 SELECT org,shop,warehouse,md5('variant1')::uuid,actor,'initial','x','receipt',10000,0 FROM fixture;
INSERT INTO reservations(organization_id,store_id,id,actor_id,batch_hash,expires_at,status)
 SELECT org,shop,md5('hold'||i)::uuid,actor,convert_to(i::text,'UTF8'),now()-interval '1 day',
 CASE WHEN i<=500 THEN 'confirmed' ELSE 'released' END
 FROM fixture CROSS JOIN generate_series(1,5000) i;
ANALYZE reservations;
INSERT INTO orders(organization_id,store_id,branch_id,id,actor_id,request_key,request_hash,reservation_id,contact,currency,total,status)
 SELECT org,shop,branch,md5('order'||i)::uuid,actor,'seed'||i,'x',md5('hold'||i)::uuid,'fixture','UZS',100,
 CASE WHEN i<=500 THEN 'confirmed' ELSE 'cancelled' END
 FROM fixture CROSS JOIN generate_series(1,5000) i;
ANALYZE orders;
INSERT INTO order_history(organization_id,store_id,order_id,version,actor_id,status,reason,created_at)
 SELECT organization_id,store_id,id,1,actor_id,status,'seed',now()-interval '1 day' FROM orders;
COMMIT;
ANALYZE;
