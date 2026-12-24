#!/usr/bin/env bash
# Everything here that could still change a file, stopped, before the last look at what there is: every service that isn't
# the machine's own (a setup's database, Docker, cron), and the user's (Superego, setup's units, what .agents/resume left
# running) with every login, terminal and background process of theirs. Run by the provider, outside any login: it isn't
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
if [[ -z ${CLOUD_MACHINES_NO_SYSTEMD:-} ]]; then
  if grep -qE "user@$me\.service|session-[^/]*\.scope" "${CLOUD_MACHINES_CGROUP:-/proc/self/cgroup}"; then no "run inside a login of the user's: it would stop itself"; fi
  units=$(running) || no "couldn't list what runs here"
  : >> "$state/stopped"
  while IFS= read -r unit; do
    own "$unit" && continue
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
  while IFS= read -r unit; do own "$unit" || left+=" $unit"; done <<< "$units"
  [[ -z ${left:-} ]] || no "still running:$left"
fi
# Every other process of the user's: all but this one and what it was run by.
exec python3 - << 'KILL'
import os, pwd, signal, subprocess, time

# Only where this user's own home, whatever HOME says, is a machine cloud-machines made: this ends all that runs.
try:
    with open(os.path.join(pwd.getpwuid(os.getuid()).pw_dir, '.superego-cloud', 'box')) as f:
        if f.read().strip() != os.environ.get('SUPEREGO_CLOUD_BOX'):
            raise SystemExit("refused: this isn't the machine it was to be run on")
except OSError:
    raise SystemExit("refused: this isn't a machine cloud-machines made")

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
            if pid in mine:
                continue
            uid = os.stat(f'/proc/{pid}').st_uid
            with open(f'/proc/{pid}/cgroup') as f:
                login = '/user.slice/' in f.read()
            # Any of the user's, and what's left of a login of theirs, whoever it runs as (sudo).
            if uid != os.getuid() and not login:
                continue
            name, fields = stat(pid)
            # Dead already, only not yet waited for.
            if fields[0] != 'Z':
                left[pid] = name
                if uid == os.getuid():
                    os.kill(pid, signal.SIGKILL)
                else:
                    subprocess.run(['sudo', 'kill', '-KILL', str(pid)], stderr=subprocess.DEVNULL)
        except (FileNotFoundError, ProcessLookupError):
            pass
    if not left:
        break
    time.sleep(0.25)
if left:
    raise SystemExit('still running: ' + ', '.join(sorted(set(left.values()))))
print('quiet')
KILL
