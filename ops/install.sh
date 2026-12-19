#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
[[ $EUID != 0 && $root != *" "* ]] || { echo "Use a dedicated non-root Linux user and path without spaces"; exit 1; }
mode=${1:-codex}
export mode
for cmd in git gh python3 systemctl; do command -v "$cmd" >/dev/null || { echo "Missing: $cmd"; exit 1; }; done
python3 -m unittest discover -s ops
mkdir -p "$HOME/.config/systemd/user" "$HOME/.config/tezroq"
python3 - <<'CHECK'
import os, socket
for host in ('api.github.com','api.linear.app','api.anthropic.com' if os.environ['mode']=='claude' else 'chatgpt.com'):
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
if [[ $mode == claude ]]; then
  source ops/claude-install.sh
else
  runtime="$(dirname "$(readlink -f "$(command -v codex)")")"
  for exe in codex codex-code-mode-host codex-exec-server; do
    test -x "$runtime/$exe" || { echo "Missing: $exe"; exit 1; }
  done
  export PATH="$runtime:$PATH"
  codex login status || codex login --device-auth
fi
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
LINEAR_API_KEY="$(sed -n 's/^LINEAR_API_KEY=//p' "$secret")" python3 ops/dispatch.py --check
export PATH
services="queue symphony"
if [[ $mode == claude ]]; then services="queue claude"; fi
for service in $services; do
  extra=""
  if [[ $service == queue ]]; then
    dir="$root"
    exec_cmd="$(command -v python3) $root/ops/dispatch.py"
  elif [[ $service == claude ]]; then
    dir="$root"
    exec_cmd="$(command -v python3) $root/ops/claude_worker.py"
    extra="EnvironmentFile=%h/.config/tezroq/claude.env"
  else
    dir="$root"
    exec_cmd="$(command -v symphony) --i-understand-that-this-will-be-running-without-the-usual-guardrails $root/WORKFLOW.md"
    # /run/user/UID is read-only inside the Codex sandbox; pnpm 12 puts its
    # store operation locks there and fails with "Read-only file system".
    # $HOME is read-only there too, so Go caches go to /tmp.
    extra="UnsetEnvironment=XDG_RUNTIME_DIR
Environment=GOCACHE=/tmp/tezroq-go/cache GOMODCACHE=/tmp/tezroq-go/mod"
  fi
  cat >"$HOME/.config/systemd/user/tezroq-$service.service" <<UNIT
[Unit]
Description=Tezroq $service
[Service]
WorkingDirectory=$dir
Environment="PATH=$PATH"
EnvironmentFile=%h/.config/tezroq/linear.env
EnvironmentFile=%h/.config/tezroq/github.env
$extra
ExecStart=$exec_cmd
Restart=on-failure
RestartSec=30
UMask=0077
[Install]
WantedBy=default.target
UNIT
done
systemctl --user daemon-reload
worker=symphony
other=claude
if [[ $mode == claude ]]; then worker=claude; other=symphony; fi
if systemctl --user cat "tezroq-$other" >/dev/null 2>&1; then
  systemctl --user disable --now "tezroq-$other"
fi
systemctl --user enable "tezroq-$worker" tezroq-queue
systemctl --user restart "tezroq-$worker"
sleep 5
systemctl --user is-active "tezroq-$worker"
systemctl --user restart tezroq-queue
systemctl --user is-active tezroq-queue
loginctl show-user "$USER" -p Linger
