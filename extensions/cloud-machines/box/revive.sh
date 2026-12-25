#!/usr/bin/env bash
# What quiet.sh stopped, running again: what was held still, the services, the user's own and Superego, their containers. Says `revived`, or last, which services
# didn't start (`not started: …`): those are kept, to be tried the next time. Exit 1: Superego didn't come back.
# guard.sh is put before this as it's sent.
set -uo pipefail
exec 2>&1
declare -F cloud_machines_guard > /dev/null || { echo "cloud-machines: refused: no guard"; exit 97; }
cloud_machines_guard
state="$HOME/.superego-cloud"
me=$(id -u)
failed=() lost=()
# First: a service may need what runs containers. Each only if it's the process it was (when it began, by the kernel).
proc=${CLOUD_MACHINES_PROC:-/proc}
# How a process held still stands (`T`: it is), if it's there and the one it was.
stands() {
  local now fields
  now=$(cat "$proc/$1/stat" 2> /dev/null) || return
  read -ra fields <<< "${now##*) }"
  [[ ${fields[19]:-} == "$2" ]] && echo "${fields[0]}"
}
if [[ -s $state/held-still ]]; then
  # What was begun last, first; and again until none is: sudo stops itself when it finds what it runs stopped.
  mapfile -t held < <(tac "$state/held-still")
  clean=0
  for _ in {1..30}; do
    left=()
    for one in "${held[@]}"; do
      read -r pid began <<< "$one"
      [[ $(stands "$pid" "$began") == T ]] || continue
      left+=("$pid")
      kill -CONT "$pid" 2> /dev/null || sudo kill -CONT "$pid" 2> /dev/null
    done
    if ((${#left[@]})); then clean=0; elif ((++clean == 3)); then break; fi
    sleep 0.1
  done
  for pid in "${left[@]}"; do lost+=("process $pid"); done
fi
((${#lost[@]})) || rm -f "$state/held-still"
if [[ -s $state/stopped ]]; then
  while IFS= read -r unit; do sudo systemctl start "$unit" || failed+=("$unit"); done < "$state/stopped"
fi
if ((${#failed[@]})); then printf '%s\n' "${failed[@]}" > "$state/stopped"; else rm -f "$state/stopped"; fi
sudo systemctl unmask --quiet --runtime "user@$me.service"
sudo systemctl reset-failed "user@$me.service" "user-runtime-dir@$me.service" 2> /dev/null
sudo loginctl enable-linger "$me"
sudo systemctl start "user@$me.service"
export XDG_RUNTIME_DIR="/run/user/$me"
if [[ -s $state/containers ]]; then
  while read -r tool id; do
    if [[ $tool == docker ]]; then
      for _ in {1..20}; do [[ -S $XDG_RUNTIME_DIR/docker.sock ]] && break; sleep 0.5; done
      export DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock"
    fi
    # One that was to be removed as it stopped can't be: said the once.
    timeout 30 "$tool" start "$id" > /dev/null < /dev/null || lost+=("$tool container ${id:0:12}")
  done < "$state/containers"
  unset DOCKER_HOST
  rm -f "$state/containers"
fi
for ((i = 0; i < 60; i++)); do
  if systemctl --user start superego.service && timeout 10 superego threads --json > /dev/null; then
    if ((${#failed[@]} + ${#lost[@]})); then echo "not started: ${failed[*]}${failed[*]:+${lost[*]:+, }}${lost[*]}"; else echo revived; fi
    exit 0
  fi
  sleep 0.5
done
echo "Superego didn't start again"
exit 1
