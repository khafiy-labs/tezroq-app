set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
if ! command -v claude >/dev/null; then
  curl -fsSL https://claude.ai/install.sh | bash -s stable
fi
claude --version
file="$HOME/.config/tezroq/claude.env"
if [[ ! -s "$file" ]]; then
  echo 'Mac terminalida claude setup-token orqali olingan Claude Pro tokenini kiriting.'
  read -rsp 'Claude Code OAuth token (hidden): ' token
  echo
  token=$(printf %s "$token" | tr -d '[:space:]')
  [[ $token == sk-ant-oat* ]] || { echo 'Expected a Claude subscription OAuth token'; exit 1; }
  printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$token" > "$file"
  unset token
fi
chmod 600 "$file"
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN
export CLAUDE_CODE_OAUTH_TOKEN="$(sed -n 's/^CLAUDE_CODE_OAUTH_TOKEN=//p' "$file")"
claude auth status >/dev/null || { echo 'Claude login failed'; exit 1; }
