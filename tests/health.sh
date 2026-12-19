#!/bin/sh
set -eu
project=${COMPOSE_PROJECT:-tezroq}
compose() { docker compose -p "$project" "$@"; }
check() {
  code=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:18080/health/$1")
  echo "$1 $code"
  test "$code" = "$2"
}
curl -fsS --retry 10 --retry-connrefused http://127.0.0.1:18333/ | grep -q ListAllMyBucketsResult
check ready 200
trap 'compose start postgres' EXIT
compose stop postgres
check ready 503
check live 200
compose up -d --wait postgres
trap - EXIT
check ready 200
