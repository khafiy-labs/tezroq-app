#!/bin/bash
# Run from the candidate root with the previous source directory and both revisions.
set -euo pipefail
previous=${1:?previous source}
old=${2:?previous SHA}
new=${3:?candidate SHA}
[[ $old =~ ^[0-9a-f]{40}$ && $new =~ ^[0-9a-f]{40}$ && $old != "$new" ]]
tmp=$(mktemp -d)
export DOCKER_CONFIG="$tmp/docker"
mkdir "$DOCKER_CONFIG"
project=tezroq-rehearsal-${tmp##*.}
project=${project,,}
compose() { docker compose -p "$project" -f "$tmp/db.yaml" "$@"; }
cleanup() {
  compose down -v --remove-orphans
  docker image rm "$project:$old" "$project:$new" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
cat >"$tmp/db.yaml" <<'YAML'
services:
  postgres:
    image: postgres:17
    cpus: 1
    mem_limit: 1g
    environment:
      POSTGRES_HOST_AUTH_METHOD: trust
    healthcheck:
      test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]
      interval: 1s
      retries: 45
networks:
  default:
    internal: true
YAML
trap cleanup EXIT
build() {
  mkdir "$tmp/$2"
  (cd "$1" && CGO_ENABLED=0 GOOS=linux go build -buildvcs=false -trimpath -o "$tmp/$2/" ./apps/api ./apps/migrate ./apps/worker)
  docker build -q --label "org.opencontainers.image.revision=$2" -t "$project:$2" -f "$1/infra/Dockerfile" "$tmp/$2"
}
build "$previous" "$old"
build . "$new"
compose up -d --wait
sql() { compose exec -T postgres psql -XqAt -v ON_ERROR_STOP=1 -U postgres "$@"; }
sed -n '/^  roles:$/,$ { /^      /p; }' compose.yaml | sql
ip() { docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$1"; }
export TEST_DATABASE_URL="postgres://postgres@$(ip "$(compose ps -q postgres)")/postgres?sslmode=disable"
run() {
  docker run --rm --cpus=1 --memory=1g --network "${project}_default" \
    --label "com.docker.compose.project=$project" "$@"
}
migrate() {
  run -e DATABASE_URL=postgres://tezroq_migrate@postgres/postgres?sslmode=disable "$project:$1" /migrate
  sql -c 'SELECT max(version_id) FROM public.goose_db_version'
}
smoke() {
  local api url
  api=$(run -d -e DB_REPLICAS=1 -e LOGIN_ORIGIN=https://example.org -e DATABASE_URL=postgres://tezroq_api@postgres/postgres?sslmode=disable "$project:$1" /api)
  url=http://$(ip "$api"):8080
  curl --noproxy '*' -fsS --retry 5 --retry-connrefused "$url/health/ready"
  sql -c "INSERT INTO tezroq.sessions(digest,provider,external_id) VALUES (sha256('$2'::bytea),'email','$2@example.org')"
  test "$(curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' -H 'Origin: https://example.org' -H 'Content-Type: application/json' -b "__Host-session=$2" -d '{"name":"Atlas"}' "$url/api/v1/organizations")" = 201
  test "$(sql -c "SELECT count(*) FROM tezroq.users u JOIN tezroq.memberships m ON m.user_id=u.id WHERE m.role='owner' AND u.email LIKE 'phase%@example.org'")" = "$3"
  echo "$2 owner HTTP 201, $3 retained"
  docker stop "$api" >/dev/null
}
migrate "$old"
sql < "$previous/database/seed/multistore.sql"
smoke "$old" phaseone 1
migrate "$new"
smoke "$new" phasetwo 2
go test -count=1 -v ./database
smoke "$old" phasethree 3
(cd "$previous" && go test -count=1 -v ./database)
