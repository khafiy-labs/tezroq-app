#!/bin/sh
# Checks the main address, the old seller links and the /maps routes of
# infra/Caddyfile.root-routes with a real Caddy.
# Use CADDY for the path of the program. It listens only on this computer.
set -eu
caddy=${CADDY:-caddy}
port=${CADDY_PORT:-18431}
url=http://127.0.0.1:$port
work=$(mktemp -d)
pid=
stop() { if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; pid=; fi; }
trap 'stop; rm -rf "$work"' EXIT
mkdir "$work/site" "$work/shop" "$work/maps" "$work/cwd"
echo START-PAGE >"$work/site/index.html"
echo MINI-APP >"$work/shop/index.html"
printf PMTiles-data >"$work/cwd/uzbekistan.pmtiles"
echo SECRET >"$work/cwd/secret.txt"
echo SECRET >"$work/maps/secret.txt"
printf '{\n\tadmin off\n\tauto_https off\n\tpersist_config off\n}\nimport %s\n' "$PWD/infra/Caddyfile.root-routes" >"$work/Caddyfile"
case $caddy in */*) caddy=$(cd "$(dirname "$caddy")" && pwd)/$(basename "$caddy") ;; esac
export XDG_DATA_HOME="$work/d" XDG_CONFIG_HOME="$work/c" TEZROQ_HOST="$url" TEZROQ_PUBLIC_ORIGIN="$url" \
  TEZROQ_API_UPSTREAM=127.0.0.1:1 TEZROQ_ADMIN_DIST="$work/site" TEZROQ_STOREFRONT_DIST="$work/shop" TEZROQ_PLATFORM_DIST="$work/site"

start() {
  (cd "$work/cwd" && "$caddy" validate --config "$work/Caddyfile" --adapter caddyfile >"$work/log" 2>&1) || { cat "$work/log"; exit 1; }
  (cd "$work/cwd" && exec "$caddy" run --config "$work/Caddyfile" --adapter caddyfile >"$work/log" 2>&1) &
  pid=$!
  curl -fsS --retry 20 --retry-connrefused --retry-delay 1 -o /dev/null "$url/" 2>>"$work/log" || { cat "$work/log"; exit 1; }
}
# expect STATUS BODY PATH [curl options]
expect() {
  want="$1 $2" path=$3
  shift 3
  got="$(curl -sS --max-time 5 --path-as-is -o "$work/body" -w '%{http_code}' "$@" "$url$path") $(cat "$work/body")"
  test "$got" = "$want" || { echo "$name: $path: got '$got', want '$want'"; exit 1; }
}
closed() {
  for path in /maps /maps/ /maps/none.pmtiles /maps/secret.txt /maps/uzbekistan.pmtiles/ /maps/x/uzbekistan.pmtiles /maps/../secret.txt /maps/%2e%2e/secret.txt /maps/..%2fsecret.txt //maps/secret.txt /maps//secret.txt /%6daps/secret.txt; do
    code=$(curl -sS --max-time 5 --path-as-is -o "$work/body" -w '%{http_code}' "$url$path")
    if grep -q SECRET "$work/body"; then echo "$name: $path is public"; exit 1; fi
    test "$code" = 404 || { echo "$name: $path: $code"; exit 1; }
  done
}
absent() {
  expect 404 "" /maps/uzbekistan.pmtiles -r 0-6
  if curl -sSI "$url/maps/uzbekistan.pmtiles" | grep -qi '^cache-control'; then echo "$name: the 404 is cached"; exit 1; fi
  closed
  expect 200 START-PAGE /orders
  stop
  echo "$name: ok"
}

# moves PATH TARGET
moves() {
  got=$(curl -sS --max-time 5 --path-as-is -o /dev/null -w '%{http_code} %{redirect_url}' "$url$1")
  test "$got" = "308 $url$2" || { echo "$name: $1: got '$got', want '308 $url$2'"; exit 1; }
}

name="main address"
unset TEZROQ_MAPS_DIR
start
for path in / /sign-in /open /open/sales /invite "/?utm_source=x"; do expect 200 START-PAGE "$path"; done
for path in /app/ "/app/?startapp=atlas" /app/cart; do expect 200 MINI-APP "$path"; done
moves /admin/sign-in /sign-in
moves "/admin/open/sales?a=1" "/open/sales?a=1"
moves "/app?startapp=atlas" "/app/?startapp=atlas"
# The target always starts with the public origin, so an old link cannot leave the site.
for path in /admin//evil.example /admin/%2F%2Fevil.example /admin/%5Cevil.example; do
  target=$(curl -sS --max-time 5 --path-as-is -o /dev/null -w '%{redirect_url}' "$url$path")
  case $target in "$url"/*) ;; *) echo "$name: $path leaves the site: $target"; exit 1 ;; esac
done
stop; echo "$name: ok"

name="without the variable"
unset TEZROQ_MAPS_DIR
start; absent
name="empty variable"
export TEZROQ_MAPS_DIR=
start
closed
stop; echo "$name: ok"
name="absent directory"
export TEZROQ_MAPS_DIR="$work/none"
start; absent
name="absent file"
export TEZROQ_MAPS_DIR="$work/maps"
start; absent
name="directory instead of the file"
mkdir "$work/maps/uzbekistan.pmtiles"
start; absent
rmdir "$work/maps/uzbekistan.pmtiles"
name="published file"
printf PMTiles-data >"$work/maps/uzbekistan.pmtiles"
start
expect 206 PMTiles /maps/uzbekistan.pmtiles -r 0-6
curl -sSI "$url/maps/uzbekistan.pmtiles" | grep -qi '^cache-control: public'
closed
stop; echo "$name: ok"
