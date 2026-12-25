# The last look at a machine about to be paused, that what was brought home of it is all there is: Superego here is held
# still (SIGSTOP), so it can't write any more; nothing of the user's may run besides (a terminal, a service, a server
# .agents/resume left, a container), nor be due to by itself; and the inventory is the one named, by the hash of its line.
# Nothing is stopped for it, and paused with its memory, all goes on as it wakes: Superego is let go by a process left here
# for that, within a moment of the machine having slept, or once its time is up (it wasn't paused after all).
#
# Says `same`, Superego still held; or, let go again: `other`, something changed; `busy: <names>`; `unknown: <why>`.
# Args: the hash, the seconds Superego may be held; then inventory.py's. Or `let-go`.
import signal, time

PROC = os.environ.get('CLOUD_MACHINES_PROC', '/proc')
STATE = os.path.join(HOME, '.superego-cloud')
HELD = os.path.join(STATE, 'held')
ME = os.getuid()
# The provider's commands run with no login session: the user's units are found here.
os.environ.setdefault('XDG_RUNTIME_DIR', f'/run/user/{ME}')


def let_go():
    try:
        with open(HELD) as f:
            os.kill(int(f.read()), signal.SIGCONT)
        os.unlink(HELD)
    except (FileNotFoundError, ProcessLookupError, ValueError):
        pass


def said(*argv):
    ran = subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    if ran.returncode:
        raise SystemExit(f'{argv[0]} {argv[1]} exited {ran.returncode}')
    return text(ran.stdout)


def hold(pid, seconds):
    """Hold a process still, with another that lets it go: as this machine's clock jumps (it was paused, and woke), or in time."""
    with open(HELD, 'w') as f:
        f.write(str(pid))
    if not os.fork():
        os.setsid()
        if os.fork():
            os._exit(0)
        null = os.open(os.devnull, os.O_RDWR)
        for n in (0, 1, 2):
            os.dup2(null, n)
        began = at = time.monotonic()
        clock = time.time()
        while at - began < seconds and there(HELD):
            time.sleep(0.2)
            now, then = time.monotonic(), time.time()
            if (then - clock) - (now - at) > 3:
                break
            at, clock = now, then
        let_go()
        os._exit(0)
    os.wait()
    os.kill(pid, signal.SIGSTOP)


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


def due():
    """What runs, or would by itself, by systemd's word: units that aren't the machine's own."""
    listed = said('systemctl', 'list-units', '--type=service', '--state=running,activating,reloading', '--plain', '--no-legend')
    waiting = said('systemctl', 'list-units', '--type=socket,timer,path', '--state=active', '--plain', '--no-legend')
    if not listed.strip():
        raise SystemExit("couldn't list what runs here")
    units = [line.split()[0] for line in (listed + waiting).splitlines() if line.strip()]
    theirs = said('systemctl', '--user', 'list-units', '--type=timer,path', '--state=active', '--plain', '--no-legend')
    return [u for u in units if not own(u)] + [u for u in (line.split()[0] for line in theirs.splitlines() if line.strip()) if not u.startswith('systemd-')]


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
                cgroup = f.read().strip().split('::', 1)[-1]
            with open(f'{PROC}/{pid}/cmdline', 'rb') as f:
                argv = f.read().split(b'\0')
        except (FileNotFoundError, ProcessLookupError):
            continue
        # Dead, only not waited for yet; or the kernel's own.
        if rest[0] == 'Z' or int(pid) == 2 or int(rest[1]) == 2:
            continue
        found[int(pid)] = {'name': name, 'parent': int(rest[1]), 'tty': int(rest[4]), 'cgroup': cgroup, 'argv': argv}
    return found


def running(superego):
    """Whatever runs here that isn't the machine's own, nor Superego, nor this."""
    all = processes()
    def up(pid):
        while pid in all:
            yield pid
            pid = all[pid]['parent']
    mine = set(up(os.getpid()))
    parents = {p['parent'] for p in all.values()}
    theirs = f'/user.slice/user-{ME}.slice/user@{ME}.service/'
    guest = int(said('systemctl', 'show', '--value', '-p', 'MainPID', 'cubicle-guest-daemon.service').strip() or 0)
    # What this left to let Superego go is a copy of it.
    me = all.get(os.getpid(), {}).get('argv')
    def known(pid, p):
        if pid in mine or p['argv'] == me or pid == superego or p['cgroup'] == '/init.scope':
            return True
        # A service may have groups of its own inside its (udev's).
        unit = next((u for u in reversed(p['cgroup'].split('/')) if u.endswith(('.service', '.scope'))), '')
        if unit == 'cubicle-guest-daemon.service':
            # What the provider's API ran here: only what keeps it awake while agents work is this extension's.
            return pid == guest or any(all[a]['argv'][3:4] == [b'keep-awake.sh'] for a in up(pid))
        if p['cgroup'].startswith(theirs):
            return unit == 'init.scope' or unit.startswith(('dbus', 'systemd-', 'gpg-agent', 'dirmngr'))
        if p['cgroup'].startswith('/system.slice/') and unit.endswith('.service'):
            return own(unit)
        # The console Cubicle keeps signed in, nothing run from it (tty1: device 4, 1).
        return p['tty'] == 4 << 8 | 1 and (p['name'] == 'login' or (p['argv'][0][:1] == b'-' and pid not in parents))
    return [p['name'] for pid, p in all.items() if not known(pid, p)]


def look(expected, seconds, names):
    superego = int(said('systemctl', '--user', 'show', '--value', '-p', 'MainPID', 'superego.service').strip() or 0)
    if not superego:
        raise SystemExit("Superego isn't run as its service")
    hold(superego, seconds)
    # What just ended (a connection of this computer's, a command of Superego's) may take a moment to be gone.
    for _ in range(15):
        left = running(superego)
        if not left:
            break
        time.sleep(0.2)
    left += due()
    if left:
        return 'busy: ' + ', '.join(sorted(set(left)))
    if hashlib.sha256(inventory(names).encode()).hexdigest() != expected:
        return 'other'
    # Still so: nobody signed in while it was read.
    left = running(superego)
    return 'busy: ' + ', '.join(sorted(set(left))) if left else 'same'


if sys.argv[1:] == ['let-go']:
    let_go()
    raise SystemExit
try:
    answer = look(sys.argv[1], int(sys.argv[2]), sys.argv[3:])
except (OSError, SystemExit, ValueError, IndexError, UnicodeError) as error:
    answer = f'unknown: {error}'
if answer != 'same':
    let_go()
print(answer)
