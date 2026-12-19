-- +goose Up
-- +goose StatementBegin
CREATE FUNCTION tezroq.reject_category_cycle() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (
   WITH RECURSIVE ancestors(id) AS (
     SELECT NEW.parent_id
     UNION
     SELECT c.parent_id FROM tezroq.categories c JOIN ancestors a ON c.id=a.id
     WHERE c.organization_id=NEW.organization_id AND c.store_id=NEW.store_id
   )
   SELECT FROM ancestors WHERE id=NEW.id
 ) THEN
   RAISE EXCEPTION 'category cycle' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
-- +goose StatementEnd

-- AFTER sees all rows of a multi-row insert. Runtime roles cannot reparent.
CREATE TRIGGER category_cycle AFTER INSERT OR UPDATE OF parent_id ON tezroq.categories
FOR EACH ROW WHEN (NEW.parent_id IS NOT NULL)
EXECUTE FUNCTION tezroq.reject_category_cycle();

-- +goose Down
DROP TRIGGER category_cycle ON tezroq.categories;
DROP FUNCTION tezroq.reject_category_cycle();
