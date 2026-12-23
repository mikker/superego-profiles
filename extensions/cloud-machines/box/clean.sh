#!/usr/bin/env bash
# Before a Box's disk is saved as a template: nothing of a machine's identity (no daemon, no ~/.superego), no logs of
# what ran (setup's output may say what it was given), no shell history.
set -euo pipefail
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
pid=$(cat "$HOME/.superego/daemon.pid" 2> /dev/null || true)
if [[ $pid =~ ^[0-9]+$ ]] && kill -0 "$pid" 2> /dev/null; then echo "cloud-machines: refused: a Superego daemon runs here"; exit 97; fi
rm -rf "$HOME/.superego" "$HOME/.superego-cloud/logs" "$HOME/.bash_history" "$HOME/.python_history"
sync
echo cleaned
