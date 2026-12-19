#!/usr/bin/env bash
# System prerequisites for the agent sandbox and app tests. Run by vps.sh as deploy (sudo -n).
# Idempotent: a pinned version already in place is left alone.
set -euo pipefail
test "$(id -un)" = deploy

go_version=1.27.5
node_version=v26.15.1
pnpm_version=12.30.1

case $(uname -m) in
  x86_64)  go_arch=amd64; node_arch=x64
           go_sha=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91
           node_sha=382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae ;;
  aarch64) go_arch=arm64; node_arch=arm64
           go_sha=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb
           node_sha=47740c479c839dec174bfffccda8207540211c4d33031759fa168472f2fa6420 ;;
  *) echo "Unsupported CPU: $(uname -m)"; exit 1 ;;
esac

# Codex sandbox and native builds.
sudo -n env DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 apt-get install -y -q bubblewrap make build-essential curl xz-utils >/dev/null

# Ubuntu 24.04 sets kernel.apparmor_restrict_unprivileged_userns=1, which makes
# bwrap fail with "setting up uid map: Permission denied". Allow userns for bwrap only.
if [[ $(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0) == 1 ]]; then
  profile=$(mktemp)
  cat >"$profile" <<'EOF'
# Allow bubblewrap (Codex sandbox) to create user namespaces. Managed by tezroq ops/vps-toolchain.sh.
abi <abi/4.0>,
include <tunables/global>

profile bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
  include if exists <local/bwrap>
}
EOF
  if ! sudo -n cmp -s "$profile" /etc/apparmor.d/bwrap; then
    sudo -n install -m 644 "$profile" /etc/apparmor.d/bwrap
    sudo -n apparmor_parser -r /etc/apparmor.d/bwrap
  fi
  rm -f "$profile"
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fetch() { # url sha256 file
  curl -fsSL -o "$tmp/$3" "$1"
  echo "$2  $tmp/$3" | sha256sum -c --quiet
}

if [[ $(/usr/local/go/bin/go env GOVERSION 2>/dev/null) != "go$go_version" ]]; then
  file=go$go_version.linux-$go_arch.tar.gz
  fetch "https://go.dev/dl/$file" "$go_sha" "$file"
  sudo -n rm -rf /usr/local/go
  sudo -n tar -C /usr/local --no-same-owner -xzf "$tmp/$file"
fi
sudo -n ln -sf /usr/local/go/bin/go /usr/local/bin/go
sudo -n ln -sf /usr/local/go/bin/gofmt /usr/local/bin/gofmt

node_dir=/usr/local/lib/nodejs/node-$node_version-linux-$node_arch
if [[ ! -x $node_dir/bin/node ]]; then
  file=node-$node_version-linux-$node_arch.tar.xz
  fetch "https://nodejs.org/dist/$node_version/$file" "$node_sha" "$file"
  sudo -n mkdir -p /usr/local/lib/nodejs
  sudo -n rm -rf /usr/local/lib/nodejs/node-*
  sudo -n tar -C /usr/local/lib/nodejs --no-same-owner -xJf "$tmp/$file"
fi
for bin in node npm npx; do sudo -n ln -sf "$node_dir/bin/$bin" "/usr/local/bin/$bin"; done

# Node 25+ no longer ships corepack; npm checks the registry integrity hash.
if [[ $("$node_dir/bin/pnpm" --version 2>/dev/null) != "$pnpm_version" ]]; then
  sudo -n env "PATH=$node_dir/bin:/usr/bin:/bin" npm install -g --no-fund --no-audit "pnpm@$pnpm_version" >/dev/null
fi
sudo -n ln -sf "$node_dir/bin/pnpm" /usr/local/bin/pnpm

echo "Toolchain: $(go version | cut -d' ' -f3), node $(node --version), pnpm $(pnpm --version), $(make --version | head -1)"
