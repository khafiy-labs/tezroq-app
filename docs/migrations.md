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

## SQL queries

Write each new query in `database/queries` and call its generated function
from `database/dbsql`. This rule applies to every package. An old query in Go
code moves to `database/queries` when you change it.

These packages have no SQL in Go code: `internal/platform/login`, `access`,
`organization` and `store`, and `internal/commerce/cart`. The test
`TestCoreBoundaries` refuses a raw query there. After you convert another
package, add it to the list `generated` in `tests/boundaries_test.go`.

1. Add the query to a file in `database/queries`.
2. Run `go generate ./database`. It needs a C compiler.
3. Commit the query together with the files in `database/dbsql`.

`make generate-check` generates the code again and fails if the result is not
equal to the commit. CI runs it as a part of `make verify`.

- Do not edit `database/dbsql` by hand.
- Do not build a query from parts. Use a parameter that disables a filter,
  for example `@branches::uuid[] IS NULL OR branch_id=ANY(@branches::uuid[])`.
- Do not cast a nullable result with `::text`. sqlc makes such a column
  required, and a NULL value then fails at run time.
- Put a space between an operator and `@name`.
- sqlc cannot read migrations 026, 043 and 048. The files in `database/sqlc`
  describe their result. If a new migration stops sqlc, add a file there and
  change the list in `sqlc.yaml`.
