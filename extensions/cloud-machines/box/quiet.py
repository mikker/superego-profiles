# The rest of quiet.sh, once services and the user's are stopped: whatever else runs here that isn't the machine's own.
# What's left of a login is ended. Anything else (a container, whoever it runs as; what runs containers, which could begin
# one; something started with sudo, or left by .agents/resume) is held still (SIGSTOP), each written down first, so that
# revive.sh has just those go on, as they were. One the user had stopped is left so. Says `quiet`; exit 1, saying why:
# something runs on, or it can't be told.
import pwd, signal, time

HELD = os.path.join(STATE, 'held-still')
CGROUPS = os.environ.get('CLOUD_MACHINES_CGROUPS', '/sys/fs/cgroup')
# Only where this user's own home, whatever HOME says, is a machine cloud-machines made: this ends all that runs. (A
# test's /proc has only what the test began.)
at = pwd.getpwuid(ME).pw_dir if PROC == '/proc' else HOME
try:
    with open(os.path.join(at, '.superego-cloud', 'box')) as f:
        if f.read().strip() != os.environ.get('SUPEREGO_CLOUD_BOX'):
            raise SystemExit("refused: this isn't the machine it was to be run on")
except OSError:
    raise SystemExit("refused: this isn't a machine cloud-machines made")


def tell(pid, what):
    try:
        os.kill(pid, what)
    except ProcessLookupError:
        pass
    except PermissionError:
        subprocess.run(['sudo', 'kill', f'-{int(what)}', str(pid)], stderr=subprocess.DEVNULL)


def still(pid, p):
    """Whether every thread of it is stopped: one in the middle of a write is only once that's done. Or its container is paused."""
    try:
        with open(f"{CGROUPS}{p['cgroup']}/cgroup.events") as f:
            if 'frozen 1' in f.read():
                return True
    except (FileNotFoundError, NotADirectoryError):
        pass
    try:
        for thread in os.listdir(f'{PROC}/{pid}/task'):
            with open(f'{PROC}/{pid}/task/{thread}/stat') as f:
                if f.read().rsplit(')', 1)[1].split()[0] not in ('T', 'Z', 'X'):
                    return False
        return True
    except (FileNotFoundError, ProcessLookupError):
        return False


provider = guest()
if not provider:
    raise SystemExit("couldn't tell which process is the provider's")
clean = 0
for _ in range(80):
    all = processes()
    mine = set(up(all, os.getpid()))
    left = {}
    for pid, p in all.items():
        runs = unit_of(p).startswith(('docker', 'containerd', 'podman', 'crio'))
        if pid in mine or (machines(all, pid, provider) and not runs) or still(pid, p):
            continue
        left[pid] = p['name']
        if p['cgroup'].startswith('/user.slice/'):
            tell(pid, signal.SIGKILL)
            continue
        with open(HELD, 'a') as f:
            f.write(f"{pid} {p['started']}\n")
            f.flush()
            os.fsync(f.fileno())
        tell(pid, signal.SIGSTOP)
    # Twice, as one begun while they were listed may not have been among them.
    clean = 0 if left else clean + 1
    if clean == 2:
        print('quiet')
        raise SystemExit
    time.sleep(0.25 if left else 0.05)
raise SystemExit('still running: ' + ', '.join(sorted(set(left.values()))))
