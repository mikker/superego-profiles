#!/usr/bin/env bash
# Superego from the checkout pushed to ~/.superego-cloud/superego (never ~/dev, where projects go), as scripts/install-machine.sh installs it, with `superego` on the
# PATH ssh's non-interactive command has (/usr/local/bin). Not started: a template must never carry a machine's
# identity, so no daemon runs and no data folder (~/.superego) is left. The daemon starts once this Box becomes a
# machine (activate.sh).
set -euo pipefail
exec 2>&1
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin"
cd "$HOME/.superego-cloud/superego"
git checkout -q -f main
pnpm_version=$(sed -n 's/.*"packageManager": *"pnpm@\([^"+]*\).*/\1/p' package.json)
if [[ -n $pnpm_version ]]; then mise use -g --quiet "pnpm@$pnpm_version"; fi
bash scripts/install-machine.sh
sudo ln -sf "$HOME/.local/bin/superego" /usr/local/bin/superego
superego daemon stop > /dev/null 2>&1 || true
rm -rf "$HOME/.superego"
echo "==> Superego $(git rev-parse --short HEAD) installed"
