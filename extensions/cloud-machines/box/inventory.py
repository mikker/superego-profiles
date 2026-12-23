# All that would go with this machine and isn't its conversations, in the repositories named: every branch and tag (and
# any other ref but those copied here from elsewhere), every worktree with what it has out and each file it has that
# isn't committed, by its contents' hash, and every stash. One line of JSON. Nothing is written, not even git's index.
#
# Whatever can't be read ends it, saying where ({"error"}): what isn't known to be there would be lost without a word. What
# git ignores isn't in it; a repository inside a worktree, or a submodule with work of its own, is named as one that
# can't be committed from here (`stuck`).
#
# Args: each repository, from home or absolute.
import hashlib, json, os, stat, subprocess, sys

HOME = os.path.expanduser('~')
ENV = {**os.environ, 'GIT_OPTIONAL_LOCKS': '0', 'LC_ALL': 'C.UTF-8'}
text = lambda b: b.decode('utf-8', 'surrogateescape')


def git(cwd, *args, ok=(0,)):
    ran = subprocess.run(['git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', *args], cwd=cwd, env=ENV, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if ran.returncode not in ok:
        raise SystemExit(f"couldn't read {cwd}: git {args[0]} exited {ran.returncode}")
    return ran.stdout


def content(path):
    """A file's contents, hashed; a link's target, not what it leads to."""
    try:
        s = os.lstat(path)
    except FileNotFoundError:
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


def digest(repo):
    """A repository inside another, as it stands: its refs, what's out, what isn't committed."""
    head = git(repo, 'rev-parse', '--verify', '--quiet', 'HEAD', ok=(0, 1))
    refs = git(repo, 'for-each-ref')
    return hashlib.sha256(json.dumps([text(head), text(refs), files(repo)], sort_keys=True).encode()).hexdigest()


def files(tree):
    fields = git(tree, 'status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignore-submodules=none').split(b'\0')
    found, i = [], 0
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
            if kind == b'2':
                index += ' from ' + text(fields[i])
                i += 1
        else:
            continue
        full = os.path.join(os.fsencode(tree), path)
        entry = {'path': text(path), 'state': state, 'index': index, 'hash': content(full)}
        # A repository inside this one: committing its folder here would keep a commit's name, and none of what's in it.
        if entry['hash'] == 'folder':
            entry['hash'], entry['stuck'] = 'repository:' + digest(full), True
        elif sub[:1] == b'S':
            entry['stuck'] = True
        elif entry['hash'] == 'special':
            entry['stuck'] = True
        found.append(entry)
    seen = {f['path'] for f in found}
    # A submodule as its parent has it committed, but at a commit no remote of its own has.
    for line in git(tree, 'ls-files', '-s', '-z').split(b'\0'):
        if not line.startswith(b'160000 '):
            continue
        path = line.split(b'\t', 1)[1]
        full = os.path.join(os.fsencode(tree), path)
        if text(path) in seen or not os.path.exists(os.path.join(full, b'.git')):
            continue
        if not git(full, 'for-each-ref', '--count=1', '--contains', 'HEAD', 'refs/remotes').strip():
            found.append({'path': text(path), 'state': 'S', 'index': '', 'hash': 'repository:' + digest(full), 'stuck': True})
    return sorted(found, key=lambda f: f['path'])


def inventory(name):
    repo = os.path.join(HOME, name)
    if not os.path.exists(repo):
        return {'dir': name, 'missing': True, 'refs': [], 'trees': [], 'stashes': []}
    refs = []
    for line in git(repo, 'for-each-ref', '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)').splitlines():
        ref, object, kind, peeled, peeledkind = text(line).split('\0')
        # Copied here from somewhere else, or git's own; stashes are below.
        if ref.startswith(('refs/remotes/', 'refs/superego/', 'refs/bisect/')) or ref == 'refs/stash':
            continue
        commit = object if kind == 'commit' else peeled if peeledkind == 'commit' else None
        refs.append({'name': ref, 'object': object, 'commit': commit})
    trees = []
    for block in text(git(repo, 'worktree', 'list', '--porcelain', '-z')).split('\0\0'):
        said = dict((line.split(' ', 1) + [''])[:2] for line in block.split('\0') if line)
        if 'worktree' not in said or 'bare' in said:
            continue
        head = said.get('HEAD', '')
        tree = {'path': said['worktree'], 'head': None if not head.strip('0') else head, 'branch': said.get('branch')}
        # Its folder is gone: what it had out is all there is of it.
        if os.path.isdir(said['worktree']):
            tree['files'] = files(said['worktree'])
        elif 'prunable' in said:
            tree['files'] = []
        else:
            raise SystemExit(f"couldn't read {said['worktree']}: no such folder")
        trees.append(tree)
    stashes = []
    if git(repo, 'rev-parse', '--verify', '--quiet', 'refs/stash', ok=(0, 1)):
        for line in git(repo, 'log', '-g', '--format=%H%x00%gs', 'refs/stash').splitlines():
            commit, title = text(line).split('\0', 1)
            stashes.append({'commit': commit, 'title': title})
    pushed = []
    for commit in sorted({r['commit'] for r in refs if r['commit']} | {t['head'] for t in trees if t['head']}):
        if git(repo, 'for-each-ref', '--count=1', '--contains', commit, 'refs/remotes').strip():
            pushed.append(commit)
    return {'dir': name, 'refs': refs, 'trees': trees, 'stashes': stashes, 'pushed': pushed}


try:
    print(json.dumps({'repos': [inventory(name) for name in sys.argv[1:]]}, sort_keys=True))
except OSError as error:
    print(json.dumps({'error': f"couldn't read {error.filename}: {error.strerror}"}))
except SystemExit as error:
    print(json.dumps({'error': str(error)}))
