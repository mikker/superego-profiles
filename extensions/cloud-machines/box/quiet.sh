#!/usr/bin/env bash
# Everything here that could still change a file, stopped, before the last look at what there is: services started since
# this machine was made (a setup's database, Docker), the user's own (Superego, setup's units, what .agents/resume left
# running) with every login, terminal and background process of theirs. Run by the provider, outside any login: it isn't
# in what it stops. revive.sh starts again what is to run. Exit 1: something is still running.
set -uo pipefail
exec 2>&1
state="$HOME/.superego-cloud"
me=$(id -u)
if [[ -z ${CLOUD_MACHINES_NO_SYSTEMD:-} ]]; then
  if grep -qE "user@$me\.service|session-[^/]*\.scope" /proc/self/cgroup; then echo "run inside a login of the user's: it would stop itself"; exit 1; fi
  : >> "$state/stopped"
  if [[ -s $state/units ]]; then
    while IFS= read -r unit; do
      case $unit in cubicle* | ssh.* | user@* | user-runtime-dir@* | session-* | systemd-* | getty@* | serial-getty@*) continue ;; esac
      grep -qxF -- "$unit" "$state/units" && continue
      grep -qxF -- "$unit" "$state/stopped" || echo "$unit" >> "$state/stopped"
      sudo systemctl stop "$unit" || { echo "couldn't stop $unit"; exit 1; }
    done < <(systemctl list-units --type=socket,timer,path,service --state=active,running --plain --no-legend | awk '{ print $1 }')
  fi
  # Its manager starts by itself for as long as they linger, and at any login: not until revive.sh.
  sudo systemctl mask --quiet --runtime "user@$me.service"
  sudo loginctl disable-linger "$me"
  sudo systemctl stop "user@$me.service"
  sudo loginctl terminate-user "$me" 2> /dev/null
fi
# Every other process of the user's: all but this one and what it was run by.
exec python3 - << 'KILL'
import os, signal, time

def stat(pid):
    with open(f'/proc/{pid}/stat') as f:
        name, rest = f.read().split('(', 1)[1].rsplit(')', 1)
    return name, rest.split()

mine, pid = set(), os.getpid()
while pid > 1:
    mine.add(pid)
    pid = int(stat(pid)[1][1])
left = {}
for _ in range(40):
    left = {}
    for pid in (int(p) for p in os.listdir('/proc') if p.isdigit()):
        try:
            if pid in mine or os.stat(f'/proc/{pid}').st_uid != os.getuid():
                continue
            name, fields = stat(pid)
            # Dead already, only not yet waited for.
            if fields[0] != 'Z':
                left[pid] = name
                os.kill(pid, signal.SIGKILL)
        except (FileNotFoundError, ProcessLookupError):
            pass
    if not left:
        break
    time.sleep(0.25)
if left:
    raise SystemExit('still running: ' + ', '.join(sorted(set(left.values()))))
print('quiet')
KILL
