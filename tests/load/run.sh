#!/bin/sh
# Loads the real API. Run from repository root with Docker Compose v2.24+.
# PROFILE=short takes 55 s at 20 and 40 requests per second.
# PROFILE=full takes 24 min at 100 and 200 and checks the p95 targets of 7.1.
set -eu
stores=${STORES:-10}
profile=${PROFILE:-short}
case "$stores" in 10|100) ;; *) echo "Use STORES=10 or 100"; exit 2;; esac
case "$profile" in short) rate=20;; full) rate=100;; *) echo "Use PROFILE=short or full"; exit 2;; esac
rate=${RATE:-$rate}
work=$(mktemp -d)
export DOCKER_CONFIG="$work" LOAD_BUILD="$work/build"
project=tezroqload$$
compose() { docker compose -p "$project" -f compose.yaml -f tests/load/compose.yaml "$@"; }
sql() { compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
cleanup() {
 compose down -v --rmi local
 rm -rf "$work"
}
trap cleanup EXIT
mkdir -p "$LOAD_BUILD"
cp infra/Dockerfile /etc/ssl/certs/ca-certificates.crt "$LOAD_BUILD"/
export CGO_ENABLED=0 GOMAXPROCS=2
go build -trimpath -o "$LOAD_BUILD"/ ./apps/api ./apps/worker ./apps/migrate
compose build api worker migrate
compose run --rm migrate
sql -v stores="$stores" < tests/load/v1.sql
sql < tests/load/v2.sql
# An empty buffer cache gives the cold results.
compose restart postgres
compose up -d --wait api worker
sql < tests/load/check.sql
sql -qc 'CREATE EXTENSION pg_stat_statements' -c 'SELECT pg_stat_statements_reset()'
compose run --rm -T k6 run -q -e PROFILE="$profile" -e RATE="$rate" -e STORES="$stores" - < tests/load/profile.js &
pid=$!
# A failed sample must not stop the test.
while kill -0 "$pid" 2>/dev/null; do
 ids=$(docker ps -q --filter "label=com.docker.compose.project=$project") || ids=""
 if test -n "$ids"; then
  docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' $ids || echo "Container metrics unavailable" >&2
 else
  echo "Container list unavailable" >&2
 fi
 sql -Atc "SELECT 'lock waits '||count(*) FROM pg_stat_activity WHERE wait_event_type='Lock'" || echo "Lock metrics unavailable" >&2
 sleep 5
done
status=0
wait "$pid" || status=$?
echo "k6 profile=$profile exit=$status"
waited=0
until test "$(sql -Atc 'SELECT count(*) FROM tezroq.outbox WHERE dispatched_at IS NULL')" = 0; do
 test "$waited" -lt 300 || { echo "The outbox is not empty after 300 s"; status=1; break; }
 sleep 1
 waited=$((waited+1))
done
echo "outbox empty after ${waited}s"
sql < tests/load/check.sql
sql -c "SELECT calls, round(mean_exec_time::numeric,2) mean_ms, round(total_exec_time::numeric) total_ms,
 shared_blks_hit/calls blocks, left(regexp_replace(query,'\s+',' ','g'),110) query
 FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 12"
exit "$status"
