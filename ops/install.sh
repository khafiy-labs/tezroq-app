#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
[[ $EUID != 0 && $root != *" "* ]] || { echo "Use a dedicated non-root Linux user and path without spaces"; exit 1; }
for cmd in git gh symphony codex python3 systemctl; do command -v "$cmd" >/dev/null || { echo "Missing: $cmd"; exit 1; }; done
python3 -m unittest discover -s ops
mkdir -p "$HOME/.config/systemd/user" "$HOME/.config/tezroq"
python3 - <<'CHECK'
import socket
for host in ('api.github.com','api.linear.app','chatgpt.com'):
    with socket.create_connection((host,443),timeout=10):
        print(host,'reachable')
CHECK
umask 077
ghfile="$HOME/.config/tezroq/github.env"
if [[ ! -s "$ghfile" ]]; then
  read -rsp "Repository-scoped GitHub token (hidden): " token
  echo
  test -n "$token"
  printf 'GH_TOKEN=%s\n' "$token" > "$ghfile"
  unset token
fi
export GH_TOKEN="$(sed -n 's/^GH_TOKEN=//p' "$ghfile")"
codex login status || codex login --device-auth
secret="$HOME/.config/tezroq/linear.env"
if [[ ! -s "$secret" ]]; then
  umask 077
  read -rsp "Linear API key (hidden): " key
  echo
  [[ -n $key ]] || exit 1
  printf 'LINEAR_API_KEY=%s\n' "$key" > "$secret"
  unset key
fi
chmod 600 "$secret"
gh api repos/khafiy-labs/tezroq-app/commits/main --jq .sha

gh api repos/khafiy-labs/tezroq-app --jq .permissions.push | grep -x true
codex login status
LINEAR_API_KEY="$(sed -n 's/^LINEAR_API_KEY=//p' "$secret")" python3 ops/dispatch.py --check
export PATH
for service in queue symphony; do
  if [[ $service == queue ]]; then
    dir="$root"
    exec_cmd="$(command -v python3) $root/ops/dispatch.py"
  else
    dir="$root"
    exec_cmd="$(command -v symphony) --i-understand-that-this-will-be-running-without-the-usual-guardrails $root/WORKFLOW.md"
  fi
  cat >"$HOME/.config/systemd/user/tezroq-$service.service" <<UNIT
[Unit]
Description=Tezroq $service
[Service]
WorkingDirectory=$dir
Environment="PATH=$PATH"
EnvironmentFile=%h/.config/tezroq/linear.env
EnvironmentFile=%h/.config/tezroq/github.env
ExecStart=$exec_cmd
Restart=on-failure
RestartSec=30
UMask=0077
[Install]
WantedBy=default.target
UNIT
done
systemctl --user daemon-reload
systemctl --user enable tezroq-symphony tezroq-queue
systemctl --user restart tezroq-symphony
sleep 5
systemctl --user is-active tezroq-symphony
systemctl --user restart tezroq-queue
systemctl --user is-active tezroq-queue
loginctl show-user "$USER" -p Linger
