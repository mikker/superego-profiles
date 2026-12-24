#!/usr/bin/env bash
# What quiet.sh stopped, running again: the services, the user's own and Superego. Says `revived`, or last, which services
# didn't start (`not started: …`): those are kept, to be tried the next time. Exit 1: Superego didn't come back.
# guard.sh is put before this as it's sent.
set -uo pipefail
exec 2>&1
declare -F cloud_machines_guard > /dev/null || { echo "cloud-machines: refused: no guard"; exit 97; }
cloud_machines_guard
state="$HOME/.superego-cloud"
me=$(id -u)
failed=()
if [[ -s $state/stopped ]]; then
  while IFS= read -r unit; do sudo systemctl start "$unit" || failed+=("$unit"); done < "$state/stopped"
fi
if ((${#failed[@]})); then printf '%s\n' "${failed[@]}" > "$state/stopped"; else rm -f "$state/stopped"; fi
sudo systemctl unmask --quiet --runtime "user@$me.service"
sudo systemctl reset-failed "user@$me.service" "user-runtime-dir@$me.service" 2> /dev/null
sudo loginctl enable-linger "$me"
sudo systemctl start "user@$me.service"
export XDG_RUNTIME_DIR="/run/user/$me"
for ((i = 0; i < 60; i++)); do
  if systemctl --user start superego.service && timeout 10 superego threads --json > /dev/null; then
    if ((${#failed[@]})); then echo "not started: ${failed[*]}"; else echo revived; fi
    exit 0
  fi
  sleep 0.5
done
echo "Superego didn't start again"
exit 1
