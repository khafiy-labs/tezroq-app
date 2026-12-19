#!/usr/bin/env bash
set -euo pipefail
test "$(id -un)" = deploy
account=tezroq-bot
home=/home/tezroq-bot
if ! id "$account" >/dev/null 2>&1; then
  sudo -n useradd --create-home --shell /bin/bash --user-group "$account"
fi
[[ $(getent passwd "$account" | cut -d: -f6) == "$home" ]]
# Docker is needed for Compose and real PostgreSQL tests. The docker group is
# root-equivalent on this host; it was accepted on 2026-12-19. Nothing else.
regroup=no
if command -v docker >/dev/null && getent group docker >/dev/null && ! id -Gn "$account" | grep -qw docker; then
  sudo -n usermod -aG docker "$account"
  regroup=yes
fi
for group in $(id -Gn "$account"); do
  [[ $group == "$account" || $group == docker ]] || { echo "Unexpected group for $account: $group"; exit 1; }
done
sudo -n install -d -m 700 -o "$account" -g "$account" "$home/bin" "$home/runner"
bash "$(dirname "$0")/vps-toolchain.sh"
mode=${1:-codex}
apps="symphony gh"
if [[ $mode == claude ]]; then apps=gh; fi
for app in $apps; do
  sudo -n install -m 755 "bin/$app" "$home/bin/$app"
done
sudo -n -Hu "$account" tar xzf - -C "$home/runner" --no-same-owner < source.tar.gz
if [[ $mode == codex ]]; then
  sudo -n -Hu "$account" python3 "$home/runner/ops/codex_package.py" < bin/codex-package.tar.gz
fi
sudo -n loginctl enable-linger "$account"
uidnum=$(id -u "$account")
# A running user manager keeps its old groups; restart it after a group change.
if [[ $regroup == yes ]]; then sudo -n systemctl restart "user@$uidnum.service"; fi
sudo -n systemctl start "user@$uidnum.service"
sudo -n -Hu "$account" env "XDG_RUNTIME_DIR=/run/user/$uidnum" "PATH=$home/bin:/usr/local/bin:/usr/bin:/bin" bash "$home/runner/ops/install.sh" "$mode"
