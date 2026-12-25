# What git has in a repository on this machine, read without writing anything, not even its index: put before
# inventory.py, still.py and hand-over.py as they're sent. Whatever can't be read ends it, saying where: what isn't known to be
# there would be lost without a word.
import hashlib, json, os, stat, subprocess, sys

HOME = os.path.expanduser('~')
ENV = {**os.environ, 'GIT_OPTIONAL_LOCKS': '0', 'LC_ALL': 'C.UTF-8', 'GIT_TERMINAL_PROMPT': '0'}
QUIET = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false']


def there(path):
    """Whether there's anything at a path. Not being let look is a failure to read, never a no (as os.path.exists has it)."""
    try:
        os.lstat(path)
        return True
    except (FileNotFoundError, NotADirectoryError):
        return False


text = lambda b: b.decode('utf-8', 'surrogateescape')


def git(cwd, *args, ok=(0,), input=None, env={}):
    # A module's repository whose folder isn't there (`cwd` a git folder): its own words on where that is are passed over.
    bare = {'GIT_DIR': cwd, 'GIT_WORK_TREE': cwd} if there(os.path.join(cwd, 'HEAD')) and not there(os.path.join(cwd, '.git')) else {}
    ran = subprocess.run(['git', *QUIET, *args], cwd=cwd, env={**ENV, **bare, **env}, input=input, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if ran.returncode not in ok:
        raise SystemExit(f"couldn't read {text(os.fsencode(cwd))}: git {args[0]} exited {ran.returncode}")
    return ran.stdout


def content(path):
    """A file's contents, hashed; a link's target, not what it leads to."""
    try:
        s = os.lstat(path)
    except (FileNotFoundError, NotADirectoryError):
        return 'none'
    h = hashlib.sha256()
    if stat.S_ISLNK(s.st_mode):
        h.update(os.fsencode(os.readlink(path)))
        return 'link:' + h.hexdigest()
    if stat.S_ISDIR(s.st_mode):
        return 'folder'
    if not stat.S_ISREG(s.st_mode):
        return 'special'
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return ('exec:' if s.st_mode & 0o100 else 'file:') + h.hexdigest()


def refs(repo):
    """Every branch and tag, and any other ref but those copied here from elsewhere and git's own."""
    found = []
    for line in git(repo, 'for-each-ref', '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)').splitlines():
        ref, object, kind, peeled, peeledkind = text(line).split('\0')
        if ref.startswith(('refs/remotes/', 'refs/superego/', 'refs/bisect/')) or ref == 'refs/stash':
            continue
        commit = object if kind == 'commit' else peeled if peeledkind == 'commit' else None
        found.append({'name': ref, 'object': object, 'commit': commit})
    return found


def stashes(repo):
    if not git(repo, 'rev-parse', '--verify', '--quiet', 'refs/stash', ok=(0, 1)):
        return []
    lines = git(repo, 'log', '-g', '--format=%H%x00%gs', 'refs/stash').splitlines()
    return [dict(zip(('commit', 'title'), text(line).split('\0', 1))) for line in lines]


def pending(gitdir):
    """Commits only something half done has: what's being merged or picked, what a rebase put aside."""
    found = set()
    for name in ('MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REBASE_HEAD', 'rebase-merge/autostash', 'rebase-merge/orig-head', 'rebase-apply/autostash', 'rebase-apply/orig-head', 'MERGE_AUTOSTASH'):
        try:
            with open(os.path.join(gitdir, name)) as f:
                found.update(line for line in f.read().split() if len(line) in (40, 64))
        except (FileNotFoundError, NotADirectoryError):
            pass
    return sorted(found)


def digest(repo):
    return 'repository:' + hashlib.sha256(json.dumps(whole(repo), sort_keys=True).encode()).hexdigest()


def own_work(repo):
    """Whether a repository inside another has anything its remotes, as it knows them, don't."""
    of = whole(repo)
    if of['stashes'] or any(t['files'] or t['pending'] for t in of['trees']) or any(not r['commit'] for r in of['refs']):
        return True
    tips = {r['commit'] for r in of['refs']} | {t['head'] for t in of['trees'] if t['head']}
    return bool(tips) and git(repo, 'rev-list', '--max-count=1', *sorted(tips), '--not', '--remotes').strip() != b''


def modules(gitdir):
    """The repositories of its submodules, checked out now or not: git keeps each under `modules`."""
    top = os.path.join(gitdir, 'modules')
    if not there(top):
        return
    for at, folders, names in os.walk(top, onerror=lambda e: (_ for _ in ()).throw(e)):
        if 'HEAD' in names and 'objects' in folders:
            yield at
            # Those of its own are its own to say.
            folders[:] = []


def files(tree):
    """What a worktree has that its commit hasn't, each with its index entry and its contents' hash."""
    fields = git(tree, 'status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignore-submodules=none').split(b'\0')
    found, i, conflict = [], 0, False
    while i < len(fields):
        line = fields[i]
        i += 1
        if not line:
            continue
        kind = line[:1]
        if kind == b'?':
            path, state, index, sub = line[2:], '??', '', b'N...'
        elif kind in b'12u':
            parts = line.split(b' ', {b'1': 8, b'2': 9, b'u': 10}[kind])
            path, state, sub = parts[-1], text(parts[1]), parts[2]
            index = ' '.join(text(p) for p in parts[3:-1])
            conflict = conflict or kind == b'u'
            if kind == b'2':
                index += ' from ' + text(fields[i])
                i += 1
        else:
            continue
        full = os.path.join(os.fsencode(tree), path)
        entry = {'path': text(path), 'state': state, 'index': index, 'hash': content(full)}
        # A repository inside this one: committing its folder here would keep a commit's name, and none of what's in it.
        if entry['hash'] == 'folder' or sub[:1] == b'S':
            if there(os.path.join(full, b'.git')):
                entry['hash'] = digest(text(full))
            entry['stuck'] = 'repository'
        elif entry['hash'] == 'special':
            entry['stuck'] = 'special'
        found.append(entry)
    # The index of one can't be made a commit, so nothing there can be put on top of it either.
    if conflict:
        for entry in found:
            entry.setdefault('stuck', 'conflict')
    seen = {f['path'] for f in found}
    inside = set()
    for line in git(tree, 'ls-files', '-s', '-z').split(b'\0'):
        if not line.startswith(b'160000 '):
            continue
        path = line.split(b'\t', 1)[1]
        full = os.path.join(os.fsencode(tree), path)
        if not there(os.path.join(full, b'.git')):
            continue
        inside.add(os.path.realpath(text(git(text(full), 'rev-parse', '--absolute-git-dir')).strip()))
        if text(path) not in seen and own_work(text(full)):
            found.append({'path': text(path), 'state': 'S', 'index': '', 'hash': digest(text(full)), 'stuck': 'repository'})
    # One that was checked out here once, its folder gone: what was done in it is still in its repository.
    gitdir = text(git(tree, 'rev-parse', '--absolute-git-dir')).strip()
    for module in modules(gitdir):
        if os.path.realpath(module) not in inside and own_work(module):
            found.append({'path': '.git' + module[len(gitdir):], 'state': 'S', 'index': '', 'hash': digest(module), 'stuck': 'repository'})
    # Files git was told to say nothing of (assume-unchanged, skip-worktree), changed.
    for line in git(tree, 'ls-files', '-v', '-z').split(b'\0'):
        if not line or not (line[:1].islower() or line[:1] == b'S') or not there(os.path.join(os.fsencode(tree), line[2:])):
            continue
        full = os.path.join(os.fsencode(tree), line[2:])
        was = git(tree, 'ls-files', '-s', '-z', '--', text(line[2:]), env={'GIT_LITERAL_PATHSPECS': '1'}).split()[1:2]
        if os.path.isfile(full) and not os.path.islink(full) and [git(tree, 'hash-object', '--', text(line[2:])).strip()] != was:
            found.append({'path': text(line[2:]), 'state': 'H', 'index': '', 'hash': content(full), 'stuck': 'hidden'})
    return sorted(found, key=lambda f: f['path'])


def trees(repo):
    found = []
    for block in text(git(repo, 'worktree', 'list', '--porcelain', '-z')).split('\0\0'):
        said = dict((line.split(' ', 1) + [''])[:2] for line in block.split('\0') if line)
        if 'worktree' not in said or 'bare' in said:
            continue
        head, path = said.get('HEAD', ''), said['worktree']
        # A submodule's first is named by its repository's folder, not by where it's checked out.
        if not found and there(os.path.join(repo, '.git')) and not there(os.path.join(path, '.git')):
            path = text(git(repo, 'rev-parse', '--show-toplevel')).rstrip('\n')
        tree = {'path': path, 'head': head if head.strip('0') else None, 'branch': said.get('branch'), 'pending': [], 'files': []}
        # Its folder is gone: what it had out is all there is of it. A module's repository, asked in its own folder, has none.
        if there(os.path.join(path, '.git')):
            tree['pending'] = pending(text(git(path, 'rev-parse', '--absolute-git-dir')).strip())
            tree['files'] = files(path)
        elif there(path) and not there(os.path.join(path, 'HEAD')) or ('prunable' not in said and not there(os.path.join(repo, 'HEAD'))):
            raise SystemExit(f"couldn't read {path}: it isn't a worktree any more")
        found.append(tree)
    return found


def large(repo):
    """The contents git LFS keeps beside git, by their names: a fetch brings the files that point at them alone."""
    top = os.path.join(repo, text(git(repo, 'rev-parse', '--git-common-dir')).strip(), 'lfs', 'objects')
    if not there(top):
        return []
    found = []
    for at, _, names in os.walk(top, onerror=lambda e: (_ for _ in ()).throw(e)):
        found += [name for name in names if len(name) == 64]
    return sorted(found)


def whole(repo):
    return {'refs': refs(repo), 'trees': trees(repo), 'stashes': stashes(repo), 'large': large(repo)}


def projects():
    path = os.path.join(HOME, '.superego', 'projects.json')
    try:
        with open(path) as f:
            return [{'id': p['id'], 'name': p.get('name') or os.path.basename((p.get('paths') or ['?'])[0]), 'paths': p.get('paths') or []} for p in json.load(f)['projects']]
    except FileNotFoundError:
        return []
    except (ValueError, KeyError, TypeError):
        raise SystemExit(f"couldn't read {path}: it isn't as Superego writes it")


def of(name):
    repo = os.path.join(HOME, name)
    if not there(repo):
        return {'dir': name, 'missing': True, 'refs': [], 'trees': [], 'stashes': [], 'large': []}
    # Not whatever repository its folder is in.
    if not there(os.path.join(repo, '.git')):
        raise SystemExit(f"couldn't read {repo}: it isn't a git repository any more")
    return {'dir': name, **whole(repo)}


def inventory(names):
    """All of the repositories named, as one line of JSON (inventory.py): the same line for as long as all of it's the same."""
    said = {}
    if names[:1] == ['--projects']:
        said['projects'] = projects()
        folders = [os.path.relpath(p, HOME) if (p + '/').startswith(HOME + '/') else p for project in said['projects'] for p in project['paths']]
        names = list(dict.fromkeys(names[1:] + folders))
        # A project's folder that's no repository has nothing git keeps: said, so it isn't taken for nothing.
        said['plain'] = [n for n in names if there(os.path.join(HOME, n)) and not there(os.path.join(HOME, n, '.git'))]
        names = [n for n in names if n not in said['plain']]
    return json.dumps({**said, 'repos': [of(name) for name in names]}, sort_keys=True)
