# KHA-67 · 2026-12-20 · dastlabki, staging emas

Isolated internal Docker network, PostgreSQL 17, one CPU and 1 GiB per
container, no published ports. Synthetic seed and fake payments only.

| Source | Local image ID (sha256) |
| --- | --- |
| 11554b47bf2d235e600972368f569c1a54cebfa8 | bd12565536be713b585872b940e8ea72c27a1e008bde10e80430c470638f9966 |
| 322779f5d6f1ffb9ec26d35460b2e87481b5c900 | 70a12dd8bf641de93fb2bb65b7bce6bfc48473b3855ee2e6c106886eb7dc4ec8 |

The previous image migrated an empty database to Goose 34. After the
multi-store seed and first HTTP 201, the candidate migrator succeeded at
34. Only monitoring and documentation changed between releases. This
exercises repeatable migration and application rollback without a down
migration. Compatibility with a new schema expansion remains untested.

| Check | Candidate | Previous after rollback |
| --- | --- | --- |
| POST /api/v1/organizations on shared DB | 201, two owners | 201, three owners |
| Publish product | pass | pass |
| Checkout | pass | pass |
| Fake payment callback | pass | pass |
| Handover and stock movement | pass | pass |
| Daily report and CSV | pass | pass |

The last five rows use TestRuntimeGrants in separate disposable databases
on the same cluster. The catalog and checkout tests exercise domain code.
The database suites took 26.690 s and 25.759 s respectively. Full HTTP
commerce and staging remain outside this rehearsal. Compose removed the
test stack and volumes.

Run from the candidate source with the test script available and the
previous source unpacked at /tmp/previous. Use clean source trees matching
the supplied revisions, which serve as image labels.

```sh
bash tests/rehearsal.sh /tmp/previous 11554b47bf2d235e600972368f569c1a54cebfa8 322779f5d6f1ffb9ec26d35460b2e87481b5c900
```
