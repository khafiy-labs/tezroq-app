# Local services

Run `make bootstrap && make up && make verify` from the repository root
with Docker Compose v2+ on the same architecture as the Go toolchain.
Use `COMPOSE_PROFILES=redis make up` for optional Redis.
`make up` applies migrations as tezroq_migrate; rerun them with `make migrate`.
`make seed` loads database/seed/multistore.sql: Atlas Savdo (two stores) and
Bahor Qandolat (one store); multi@example.org is a member of all three.
Atlas Chilonzor also has chilonzor-{admin,seller,warehouse,finance,courier}@example.org,
one per standard role; the seller and the warehouse keeper are limited to one branch.
The worker waits for shutdown until job processing is added in B07.

Local login emails appear in .local-mail. Read docs/login.md for the steps.

The checkout map needs a local map file: `make maps MAP_BUILD=YYYYMMDD` (docs/maps.md).
Without it the map buttons stay hidden.

Only use disposable test data. PostgreSQL trusts the private Compose
network and has no published port. SeaweedFS S3 accepts anonymous requests
at http://127.0.0.1:18333. Neither service is configured for durable storage.

Run `sh tests/health.sh` to list buckets and exercise the database outage.
This stops and restarts the local postgres service. Check recovery with
`curl -i http://127.0.0.1:18080/health/ready`.
Use the same COMPOSE_PROJECT value throughout (default tezroq).
Stop with `COMPOSE_PROFILES=redis make down`.
