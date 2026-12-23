#!/usr/bin/env bash
# This Box becomes a Superego machine: its daemon installed as a service that outlives logouts and reboots, and
# started. Its data folder (and so its machine id) is made now, never before: no template has one.
set -euo pipefail
exec 2>&1
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin"
superego daemon install
echo "==> Daemon installed"
