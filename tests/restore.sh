#!/usr/bin/env bash
# Monthly T12 drill. Run from repository root with Docker Compose and GnuPG.
set -euo pipefail
umask 077
work=$(mktemp -d)
export GNUPGHOME=$work DOCKER_CONFIG=$work LOAD_BUILD=$work/build
project=t12${work##*.}
project=${project,,}
target=$project-recovered
compose() { docker compose -p "$project" -f compose.yaml -f tests/load/compose.yaml "$@"; }
cleanup() {
  docker rm -fv "$target" >/dev/null 2>&1 || true
  compose down -v --rmi local
  rm -rf "$work"
}
trap cleanup EXIT
mkdir "$LOAD_BUILD"
cp infra/Dockerfile /etc/ssl/certs/ca-certificates.crt "$LOAD_BUILD/"
CGO_ENABLED=0 go build -trimpath -o "$LOAD_BUILD/" ./apps/{api,worker,migrate}
compose run --rm --build migrate
src=$(compose ps -q postgres)
image=$(docker inspect -f '{{.Image}}' "$src")
sql() { docker exec -i "$1" psql -XqAt -v ON_ERROR_STOP=1 -U postgres "${@:2}"; }
docker exec -u postgres "$src" mkdir /tmp/wal
sql "$src" <<'SQL'
ALTER SYSTEM SET archive_mode = on;
ALTER SYSTEM SET archive_command = 'cp %p /tmp/wal/%f';
SQL
compose restart postgres
compose up --wait postgres
sql "$src" -v stores=1 <tests/load/v1.sql
docker exec -u postgres "$src" pg_basebackup -D /tmp/base -X stream
docker exec -u postgres "$src" pg_verifybackup /tmp/base

# Independent fake provider statement and versioned media object.
echo 'provider-1|UZS|100' >"$work/provider"
printf 'T12 attachment v1' >"$work/file.v1"
sha256sum <"$work/file.v1" >"$work/digest"
sql "$src" <<'SQL'
BEGIN;
INSERT INTO tezroq.payments(organization_id,store_id,order_id,actor_id,method,source,request_key,currency,amount_minor)
 SELECT organization_id,store_id,id,actor_id,'fake','provider-1','receipt-1',currency,total
 FROM tezroq.orders WHERE id=md5('order1')::uuid;
INSERT INTO tezroq.media(organization_id,store_id,id,owner_id)
 SELECT organization_id,store_id,md5('file.v1')::uuid,actor_id FROM tezroq.payments;
COMMIT;
SQL
controls() {
  sql "$1" <<'SQL'
SET search_path=tezroq,public;
SELECT row_to_json(o) FROM orders o WHERE id=md5('order1')::uuid;
SELECT row_to_json(j) FROM journal_lines j ORDER BY account;
SELECT row_to_json(b) FROM stock_balances b;
SELECT row_to_json(m) FROM media m WHERE id=md5('file.v1')::uuid;
SQL
}
controls "$src" >"$work/expected"
test "$(wc -l <"$work/expected")" = 5
segment=$(sql "$src" -c 'SELECT pg_walfile_name(pg_switch_wal())')
timeout 60 docker exec "$src" sh -c 'until test -f "$PGDATA/pg_wal/archive_status/$1.done"; do sleep 1; done' sh "$segment"
openssl rand -hex 32 >"$work/key"
crypt() { gpg --batch --pinentry-mode loopback --passphrase-file "$work/key" "$@"; }
docker exec "$src" tar -C /tmp -cf - base wal | crypt -c >"$work/db.gpg"
crypt -c <"$work/file.v1" >"$work/media.gpg"
rm "$work/file.v1"
compose down -v
incident=$(date +%s%3N)
docker create --network none --name "$target" "$image" sh -ec '
  echo "restore_command = '\''cp /tmp/wal/%f %p'\''" >> /tmp/base/postgresql.auto.conf
  touch /tmp/base/recovery.signal
  export PGDATA=/tmp/base
  exec docker-entrypoint.sh postgres -c archive_mode=off
'
crypt -d "$work/db.gpg" | docker cp -a - "$target:/tmp"
docker start "$target"
crypt -d "$work/media.gpg" >"$work/restored"
sha256sum <"$work/restored" | cmp "$work/digest" -
timeout 90 docker exec "$target" sh -c 'until pg_isready -U postgres -q; do sleep 1; done'
controls "$target" | cmp "$work/expected" -
sql "$target" -c "SELECT source,currency,amount_minor FROM tezroq.payments" | cmp "$work/provider" -
point=$(sql "$target" -c 'SELECT floor(extract(epoch FROM pg_last_xact_replay_timestamp())*1000)::bigint WHERE NOT pg_is_in_recovery()')
test -n "$point"
rpo=$((incident-point))
rto=$(($(date +%s%3N)-incident))
echo "T12 matched order, journal pair, stock, media and provider. RPO $rpo/900000 ms, RTO $rto/7200000 ms"
(( rpo >= 0 && rpo <= 900000 && rto <= 7200000 ))
