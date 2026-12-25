# The last look at a machine about to be paused, that what was brought home of it is all there is: Superego here is held
# still (SIGSTOP), so it can't write any more; nothing of the user's may run besides (a terminal, a service, a server
# .agents/resume left, a container), nor be due to by itself; and the inventory is the one named, by the hash of its line.
# Nothing is stopped for it, and paused with its memory, all goes on as it wakes: Superego is let go by a process left here
# for that, within a moment of the machine having slept, or once its time is up (it wasn't paused after all).
#
# Says `same`, Superego still held; or, let go again: `other`, something changed; `busy: <names>`; `unknown: <why>`.
# Args: the hash, the seconds Superego may be held; then inventory.py's. Or `let-go`.
import signal, time

HELD = os.path.join(STATE, 'held')
# The provider's commands run with no login session: the user's units are found here.
os.environ.setdefault('XDG_RUNTIME_DIR', f'/run/user/{ME}')


def let_go():
    try:
        with open(HELD) as f:
            os.kill(int(f.read()), signal.SIGCONT)
        os.unlink(HELD)
    except (FileNotFoundError, ProcessLookupError, ValueError):
        pass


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


def due():
    """What runs, or would by itself, by systemd's word: units that aren't the machine's own."""
    listed = said('systemctl', 'list-units', '--type=service', '--state=running,activating,reloading', '--plain', '--no-legend')
    waiting = said('systemctl', 'list-units', '--type=socket,timer,path', '--state=active', '--plain', '--no-legend')
    if not listed.strip():
        raise SystemExit("couldn't list what runs here")
    units = [line.split()[0] for line in (listed + waiting).splitlines() if line.strip()]
    theirs = said('systemctl', '--user', 'list-units', '--type=timer,path', '--state=active', '--plain', '--no-legend')
    return [u for u in units if not own(u)] + [u for u in (line.split()[0] for line in theirs.splitlines() if line.strip()) if not u.startswith('systemd-')]


def running(superego):
    """Whatever runs here that isn't the machine's own, nor Superego, nor this."""
    all = processes()
    mine = set(up(all, os.getpid()))
    provider = guest()
    # What this left to let Superego go is a copy of it.
    me = all.get(os.getpid(), {}).get('argv')
    theirs = f'/user.slice/user-{ME}.slice/user@{ME}.service/'
    def known(pid, p):
        if pid in mine or p['argv'] == me or pid == superego or machines(all, pid, provider):
            return True
        # What keeps it awake while agents work is this extension's.
        if unit_of(p) == 'cubicle-guest-daemon.service':
            return any(all[a]['argv'][3:4] == [b'keep-awake.sh'] for a in up(all, pid))
        inside = p['cgroup'].removeprefix(theirs).split('/')[-1]
        return p['cgroup'].startswith(theirs) and inside.startswith(('init.scope', 'dbus', 'systemd-', 'gpg-agent', 'dirmngr'))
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
