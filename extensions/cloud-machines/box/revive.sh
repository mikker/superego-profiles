#!/usr/bin/env bash
# What quiet.sh stopped, running again: the services started since this machine was made, the user's own and Superego.
# Exit 1: Superego didn't come back.
set -uo pipefail
exec 2>&1
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin"
state="$HOME/.superego-cloud"
me=$(id -u)
if [[ -s $state/stopped ]]; then
  while IFS= read -r unit; do sudo systemctl start "$unit" || echo "couldn't start $unit again"; done < "$state/stopped"
fi
rm -f "$state/stopped"
sudo systemctl unmask --quiet --runtime "user@$me.service"
sudo systemctl reset-failed "user@$me.service" "user-runtime-dir@$me.service" 2> /dev/null
sudo loginctl enable-linger "$me"
sudo systemctl start "user@$me.service"
export XDG_RUNTIME_DIR="/run/user/$me"
for ((i = 0; i < 60; i++)); do
  if systemctl --user start superego.service && timeout 10 superego threads --json > /dev/null; then echo revived; exit 0; fi
  sleep 0.5
done
exit 1
