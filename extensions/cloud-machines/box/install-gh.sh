#!/usr/bin/env bash
# gh on a machine whose template has none yet. apt.sh is put before this as it's sent.
set -uo pipefail
exec 2>&1
install_gh || { echo "gh couldn't be installed"; exit 1; }
echo "==> gh installed"
