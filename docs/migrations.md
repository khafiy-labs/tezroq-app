# PostgreSQL migrations

For Goose Up, put `-- +goose NO TRANSACTION` before Up and use
`CREATE INDEX CONCURRENTLY`, including for unique indexes. Attach a
unique constraint with `UNIQUE USING INDEX`. For ALTER TABLE on an
existing table, add named CHECK and FOREIGN KEY constraints NOT VALID,
then issue a separate VALIDATE CONSTRAINT after committing the addition.
See 024 and 040. Inline constraints in CREATE TABLE are fine.

Run `python3 -m unittest discover -s ops`. The guard checks conventional
SQL in 024, 038 and 040 onward. Review dynamic SQL manually. The migrator
allows 3 seconds to acquire a lock and 15 minutes per statement. After a
partial nontransactional failure, inspect committed changes and invalid
indexes before retrying. Reconcile the schema with a reviewed repair.

007 (memberships), 024 (consumed reservations and history) and 039
(quotes and order sources) refuse Down. Roll forward or restore a verified
backup in isolation. Never automate destructive Down. Already applied
versions are untouched by Goose.
