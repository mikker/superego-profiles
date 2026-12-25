# What runs on this machine, and which of it is the machine's own: put before still.py and quiet.py as they're sent.
import os, subprocess

PROC = os.environ.get('CLOUD_MACHINES_PROC', '/proc')
HOME = os.path.expanduser('~')
STATE = os.path.join(HOME, '.superego-cloud')
ME = os.getuid()
text = lambda b: b.decode('utf-8', 'surrogateescape')


def said(*argv):
    ran = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if ran.returncode:
        raise SystemExit(f'{argv[0]} {argv[1]} exited {ran.returncode}')
    return text(ran.stdout)


def own(unit):
    """A system unit that's the machine's own, as quiet.sh has it."""
    if unit.startswith(('cron', 'anacron', 'atd')):
        return False
    if unit.startswith(('cubicle', 'ssh.', 'ssh@', 'sshd', 'dbus', 'systemd-', 'user@', 'user-', 'session-', 'init.', 'getty@', 'serial-getty@', 'network', 'ifup', 'cloud-', 'polkit', 'chrony', 'rsyslog')) or 'guest' in unit:
        return True
    # What one of its own timers runs (its package updates), too.
    return unit in OWN or unit.removesuffix('.service') + '.timer' in OWN


try:
    with open(os.path.join(STATE, 'units')) as f:
        OWN = set(f.read().split())
except FileNotFoundError:
    # One made before that was noted: what isn't known to be its own is the user's.
    OWN = set()


def processes():
    found = {}
    for pid in os.listdir(PROC):
        if not pid.isdigit():
            continue
        try:
            with open(f'{PROC}/{pid}/stat') as f:
                name, rest = f.read().split('(', 1)[1].rsplit(')', 1)
            rest = rest.split()
            with open(f'{PROC}/{pid}/cgroup') as f:
                version, _, cgroup = f.read().strip().rpartition('::')
            if version != '0':
                raise SystemExit("couldn't tell what runs here: its control groups aren't version 2")
            with open(f'{PROC}/{pid}/cmdline', 'rb') as f:
                argv = f.read().split(b'\0')
        except (FileNotFoundError, ProcessLookupError):
            continue
        # Dead, only not waited for yet (not with a thread that still runs); or the kernel's own.
        if (rest[0] == 'Z' and int(rest[17]) < 2) or int(pid) == 2 or int(rest[1]) == 2:
            continue
        found[int(pid)] = {'name': name, 'state': rest[0], 'started': rest[19], 'parent': int(rest[1]), 'tty': int(rest[4]), 'cgroup': cgroup, 'argv': argv}
    return found


def unit_of(p):
    """This machine's service or scope a process is in: the outermost, as one may have groups of its own inside (udev's; a container's own systemd)."""
    return next((u for u in p['cgroup'].split('/') if u.endswith(('.service', '.scope'))), '')


def guest():
    """The provider's own process here, that runs its API's commands."""
    return int(said('systemctl', 'show', '--value', '-p', 'MainPID', 'cubicle-guest-daemon.service').strip() or 0)


def up(all, pid):
    while pid in all:
        yield pid
        pid = all[pid]['parent']


def machines(all, pid, provider):
    """Whether a process is the machine's own: its services, the provider's, and the console that's kept signed in with nothing run from it."""
    p = all[pid]
    if p['cgroup'] == '/init.scope':
        return True
    if pid == provider:
        return True
    unit = unit_of(p)
    if p['cgroup'].startswith('/system.slice/') and unit.endswith('.service'):
        # What the provider's API ran is somebody's.
        return unit != 'cubicle-guest-daemon.service' and own(unit)
    # tty1: device 4, 1.
    return p['tty'] == 4 << 8 | 1 and (p['name'] == 'login' or (p['argv'][0][:1] == b'-' and all.get(p['parent'], {}).get('name') == 'login' and not any(q['parent'] == pid for q in all.values())))
