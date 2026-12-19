#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
key="$HOME/.ssh/id_ed25519_micro_core_server"
test -f "$key" || { echo 'Mac SSH key not found'; exit 1; }
tmp=$(mktemp -d /tmp/tezroq.XXXXXXXX)
host=deploy@77.216.246.240
opts=(-F /dev/null -o IdentitiesOnly=yes -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o StrictHostKeyChecking=yes -o ConnectTimeout=12 -i "$key" -S "$tmp/socket")
cleanup() {
  if [[ -S "$tmp/socket" ]]; then ssh "${opts[@]}" -o ProxyCommand=false -O exit "$host" 2>/dev/null || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
ssh "${opts[@]}" -MNf "$host"
remote() {
  [[ -S "$tmp/socket" ]] || exit 1
  ssh "${opts[@]}" -o ProxyCommand=false "$@"
}
cpu=$(remote "$host" 'set -e; sudo -n true; command -v git python3 systemctl >/dev/null; uname -m')
mkdir "$tmp/bin"
here=$PWD
mode=${1:-codex}
[[ $mode == codex || $mode == claude ]] || exit 2
(cd "$tmp/bin"; python3 "$here/ops/bundle.py" "$cpu" "$mode")
git archive --format=tar HEAD | gzip > "$tmp/source.tar.gz"
remote "$host" 'set -eu; umask 077; mkdir -p "$HOME/tezroq-install"; tar xzf - -C "$HOME/tezroq-install"; cd "$HOME/tezroq-install"; tar xzf source.tar.gz' < <(COPYFILE_DISABLE=1 tar czf - -C "$tmp" bin source.tar.gz)
remote -t "$host" "cd ~/tezroq-install && bash ops/vps.sh $mode"
