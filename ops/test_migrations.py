"""Enforce online DDL in Goose Up sections."""
import re
import unittest
from pathlib import Path


def check_online(sql):
    up = sql.split("-- +goose Down")[0]
    concurrent = "-- +goose NO TRANSACTION" in up.splitlines()
    clean = re.sub(r"/\*.*?\*/|--[^\n]*", " ", up, flags=re.S)
    statements = [" ".join(s.lower().split()) for s in clean.split(";")]
    for i, stmt in enumerate(statements):
        index = re.search(r"\bcreate (?:unique )?index (concurrently )?", stmt)
        if index and not (concurrent and index[1]):
            raise ValueError("use CONCURRENTLY and Goose NO TRANSACTION")
        table = re.match(r"alter table ([\w.]+) ", stmt)
        if not table:
            continue
        for clause in re.split(r"(?: |,) *add ", stmt)[1:]:
            name = re.match(r"constraint (\w+) ", clause)
            if name:
                clause = clause[name.end():]
            if re.search(r"\bunique\b(?! using index )", clause):
                raise ValueError("attach a concurrent unique index with USING INDEX")
            if re.search(r"\b(check|foreign key|references)\b", clause):
                if not name or not clause.rstrip(",").endswith(" not valid"):
                    raise ValueError("use named NOT VALID constraints")
                validate = f"alter table {table[1]} validate constraint {name[1]}"
                if validate not in statements[i + 1:]:
                    raise ValueError("validate the constraint in a later statement")


class OnlineDDL(unittest.TestCase):
    def test_up(self):
        for path in Path("database/migrations").glob("*.sql"):
            version = int(path.name.split("_")[0])
            if version in (24, 38) or version >= 40:
                with self.subTest(path=path):
                    check_online(path.read_text())

    def test_reject_unsafe(self):
        for stmt in (
            "CREATE INDEX CONCURRENTLY ix ON t(x);",
            "-- +goose NO TRANSACTION\nCREATE UNIQUE INDEX ix ON t(x);",
            "ALTER TABLE t ADD UNIQUE(x);",
            "ALTER TABLE t ADD CHECK(x>0);",
            "ALTER TABLE t ADD CONSTRAINT fk FOREIGN KEY(x) REFERENCES u NOT VALID;",
        ):
            with self.subTest(stmt=stmt), self.assertRaises(ValueError):
                check_online(stmt)
