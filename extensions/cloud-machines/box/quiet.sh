#!/usr/bin/env bash
# Everything here that could still change a file, stopped, before the last look at what there is: every service that isn't
# the machine's own (a setup's database, Docker, cron), and the user's (Superego, setup's units, what .agents/resume left
# running) with every login, terminal and background process of theirs. Containers, whoever's, and what else runs outside
# their logins are held still instead (quiet.py), to go on as they were. Run by the provider, outside any login: it isn't
# in what it stops. revive.sh starts again what's to run. Exit 1, saying what: it couldn't be told, or something runs on.
# guard.sh is put before this as it's sent.
set -uo pipefail
exec 2>&1
declare -F cloud_machines_guard > /dev/null || { echo "cloud-machines: refused: no guard"; exit 97; }
cloud_machines_guard
state="$HOME/.superego-cloud"
me=$(id -u)
no() { echo "$*"; exit 1; }
running() {
  local all
  all=$(systemctl list-units --type=socket,timer,path,service --state=active,running,activating,reloading --plain --no-legend) || return 1
  [[ -n $all ]] || return 1
  awk '{ print $1 }' <<< "$all"
}
# The machine's own: what it can't be reached or run without; and, where it's known, what ran before anything was
# installed (claim.sh), but for what runs jobs of the user's.
own() {
  case $1 in
    cubicle* | *guest* | ssh.* | ssh@* | sshd* | dbus* | systemd-* | user@* | user-*@* | session-* | init.* | getty@* | serial-getty@* | network* | ifup* | cloud-* | polkit* | chrony* | rsyslog*) return 0 ;;
    cron* | anacron* | atd*) return 1 ;;
  esac
  [[ -s $state/units ]] && grep -qxF -- "$1" "$state/units"
}
# What runs containers: stopped, it would end them, and not start them again. Held still, with them.
runtime() { case $1 in docker* | containerd* | podman* | crio*) return 0 ;; esac; return 1; }
# Containers of the user's own (rootless) end with their services: each is written down first, to be started again.
theirs() {
  local tool=$1
  shift
  if [[ $tool == docker ]]; then DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock" timeout 30 docker "$@"; else timeout 30 podman "$@"; fi
}
tools=()
if pgrep -u "$me" -x conmon > /dev/null; then tools+=(podman); fi
if [[ -S $XDG_RUNTIME_DIR/docker.sock ]]; then tools+=(docker); fi
for tool in "${tools[@]}"; do
  ids=$(theirs "$tool" ps -q --no-trunc 2> /dev/null) || no "couldn't list the user's $tool containers"
  for id in $ids; do
    grep -qxF -- "$tool $id" "$state/containers" 2> /dev/null || echo "$tool $id" >> "$state/containers"
    theirs "$tool" stop -t 5 "$id" > /dev/null || no "couldn't stop $tool container ${id:0:12}"
  done
done
if [[ -z ${CLOUD_MACHINES_NO_SYSTEMD:-} ]]; then
  if grep -qE "user@$me\.service|session-[^/]*\.scope" "${CLOUD_MACHINES_CGROUP:-/proc/self/cgroup}"; then no "run inside a login of the user's: it would stop itself"; fi
  units=$(running) || no "couldn't list what runs here"
  : >> "$state/stopped"
  while IFS= read -r unit; do
    { own "$unit" || runtime "$unit"; } && continue
    # Written down before it's stopped: whatever happens, it's started again.
    grep -qxF -- "$unit" "$state/stopped" || echo "$unit" >> "$state/stopped"
    sudo systemctl stop "$unit" || no "couldn't stop $unit"
  done <<< "$units"
  # The user's manager starts by itself for as long as they linger, and at any login: not until revive.sh.
  sudo systemctl mask --quiet --runtime "user@$me.service" || no "couldn't keep the user's services from starting"
  sudo loginctl disable-linger "$me" || no "couldn't end lingering"
  sudo systemctl stop "user@$me.service" || no "couldn't stop the user's services"
  # No login there is no failure: what's left of one is looked for below.
  sudo loginctl terminate-user "$me" 2> /dev/null
  if systemctl is-active --quiet "user@$me.service"; then no "still running: user@$me.service"; fi
  # Asked again: one stopped may have been started by another (a socket, a restart).
  units=$(running) || no "couldn't list what runs here"
  while IFS= read -r unit; do own "$unit" || runtime "$unit" || left+=" $unit"; done <<< "$units"
  [[ -z ${left:-} ]] || no "still running:$left"
fi
# Every other process that could write: quiet.py, which running.py and this are put before as they're sent.
