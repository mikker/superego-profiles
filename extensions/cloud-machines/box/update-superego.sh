#!/usr/bin/env bash
# Superego here made what was pushed to ~/.superego-cloud/superego, its daemon started again on it. Refused (exit 1)
# while a thread works here, as install-machine.sh refuses it.
set -euo pipefail
exec 2>&1
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
cd "$HOME/.superego-cloud/superego"
git checkout -q -f main
pnpm_version=$(sed -n 's/.*"packageManager": *"pnpm@\([^"+]*\).*/\1/p' package.json)
if [[ -n $pnpm_version ]]; then mise use -g --quiet "pnpm@$pnpm_version"; fi
bash scripts/install-machine.sh
echo "==> Superego $(git rev-parse --short HEAD) runs"
