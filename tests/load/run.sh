#!/bin/sh
# Run from repository root with Docker Compose v2.24+.
set -eu
stores=${STORES:-10}
case "$stores" in 10|100) ;; *) echo "Use STORES=10 or 100"; exit 2;; esac
work=$(mktemp -d)
export DOCKER_CONFIG="$work" LOAD_BUILD="$work/build"
project=kha42load$$
compose() { docker compose -p "$project" -f compose.yaml -f tests/load/compose.yaml "$@"; }
sql() { compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
cleanup() {
 compose down -v --rmi local
 rm -rf "$work"
}
trap cleanup EXIT
mkdir -p "$LOAD_BUILD"
cp infra/Dockerfile "$LOAD_BUILD"/
export CGO_ENABLED=0 GOMAXPROCS=2
go build -trimpath -o "$LOAD_BUILD"/api ./tests/load
go build -trimpath -o "$LOAD_BUILD"/ ./apps/worker ./apps/migrate
compose build api worker migrate
compose run --rm migrate
sql -v stores="$stores" < tests/load/v1.sql
compose up -d --wait api worker
sql < tests/load/check.sql
for rate in 20 50; do
 compose run --rm -T k6 run -q -e RATE="$rate" -e STORES="$stores" - < tests/load/profile.js &
 pid=$!
 while kill -0 "$pid" 2>/dev/null; do
  ids=$(docker ps -q --filter "label=com.docker.compose.project=$project") || ids=""
  if test -n "$ids"; then
   docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' $ids || echo "Container metrics unavailable" >&2
  else
   echo "Container list unavailable" >&2
  fi
  sql -Atc "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock'" || echo "Lock metrics unavailable" >&2
  sleep 1
 done
 status=0
 wait "$pid" || status=$?
 echo "k6 rate=$rate exit=$status"
 sql < tests/load/check.sql
 test "$status" -eq 0 || exit "$status"
done
