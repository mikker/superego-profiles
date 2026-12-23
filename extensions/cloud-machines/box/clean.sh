#!/usr/bin/env bash
# Before a Box's disk is saved as a template: nothing of a machine's identity (no daemon, no ~/.superego), no logs of
# what ran (setup's output may say what it was given), no shell history, and none of what cloud-machines itself put
# there that's yours (git's name and email: set again on each machine). What a project's setup wrote stays: it's
# what the template is for, and it's the user's to know (the New dialog says so).
set -euo pipefail
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
pid=$(cat "$HOME/.superego/daemon.pid" 2> /dev/null || true)
if [[ $pid =~ ^[0-9]+$ ]] && kill -0 "$pid" 2> /dev/null; then echo "cloud-machines: refused: a Superego daemon runs here"; exit 97; fi
rm -rf "$HOME/.superego" "$HOME/.superego-cloud/logs" "$HOME/.bash_history" "$HOME/.python_history"
git config --global --unset user.name 2> /dev/null || true
git config --global --unset user.email 2> /dev/null || true
sync
echo cleaned
