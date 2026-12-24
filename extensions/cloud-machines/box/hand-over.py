# Before a machine goes: what isn't committed in the worktrees named is, as it was agreed to and in no other state; and
# commits no branch or tag holds are given a name to be fetched by (refs/superego/out/<n>). Reads
# ~/.superego-cloud/hand-over.json:
#   { "message", "staged", "commit": [{ "path", "head", "branch", "files": [as repo.py says them] }], "out": [{ "dir", "commits" }] }
# Says {"made": {path: head}}: the commit each worktree is at now; or {"changed": path}, it isn't as it was agreed to:
# whatever was committed by then is kept, and it's all looked at again. Commits are made from trees written down and
# checked (no hooks, no signing, nothing of `git commit`'s own choosing), each put on the one before by its name.
with open(os.path.join(HOME, '.superego-cloud', 'hand-over.json')) as f:
    plan = json.load(f)


class Changed(Exception):
    pass


def out(cwd, *args, **more):
    return text(git(cwd, *args, **more)).strip()


def commit(path, tree, parents, message, old):
    named = {} if out(path, 'config', 'user.email', ok=(0, 1)) else {f'GIT_{who}_{what}': value for who in ('AUTHOR', 'COMMITTER') for what, value in (('NAME', 'Superego'), ('EMAIL', 'superego@localhost'))}
    made = out(path, 'commit-tree', tree, *(x for p in parents for x in ('-p', p)), '-m', message, env=named)
    # Only from where it was: another's commit meanwhile isn't written over.
    try:
        git(path, 'update-ref', '-m', 'Before the machine goes', 'HEAD', made, old or '0' * len(made))
    except SystemExit:
        raise Changed(path)
    return made


def hand_over(tree):
    path, head, agreed = tree['path'], tree['head'], tree['files']
    mine = [f for f in agreed if not f.get('stuck')]
    staged = [f for f in mine if f['state'][0] not in '.?']
    beside = [f for f in mine if f['state'][1] != '.']
    where = lambda: (out(path, 'rev-parse', '--verify', '--quiet', 'HEAD', ok=(0, 1)) or None, out(path, 'symbolic-ref', '--quiet', 'HEAD', ok=(0, 1)) or None)
    # The index as a tree, then whether all is as it was agreed to, then the index the same still: so the tree is what
    # was agreed to, whatever happens after.
    index = out(path, 'write-tree')
    if where() != (head, tree['branch']) or files(path) != agreed or out(path, 'write-tree') != index:
        raise Changed(path)
    if staged:
        merging = pending_merge(path)
        head = commit(path, index, ([head] if head else []) + merging, plan['staged' if beside else 'message'], head)
    if not beside:
        return head
    git(path, 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul', input=b'\0'.join(os.fsencode(f['path']) for f in beside), env={'GIT_LITERAL_PATHSPECS': '1', 'GIT_OPTIONAL_LOCKS': '1'})
    index = out(path, 'write-tree')
    left = {f['path']: f for f in files(path)}
    for f in beside:
        now = left.get(f['path'])
        # In the index as it is in the folder, and in the folder as it was agreed to.
        if content(os.path.join(os.fsencode(path), os.fsencode(f['path']))) != f['hash'] or (now and now['state'][1] != '.'):
            raise Changed(path)
    if out(path, 'write-tree') != index or where()[0] != head:
        raise Changed(path)
    return commit(path, index, [head] if head else [], plan['message'], head) if index != (out(path, 'rev-parse', head + '^{tree}') if head else '') else head


def pending_merge(path):
    try:
        with open(os.path.join(text(git(path, 'rev-parse', '--absolute-git-dir')).strip(), 'MERGE_HEAD')) as f:
            return f.read().split()
    except FileNotFoundError:
        return []


try:
    made = {tree['path']: hand_over(tree) for tree in plan['commit']}
    for repo in plan['out']:
        cwd = os.path.join(HOME, repo['dir'])
        for ref in out(cwd, 'for-each-ref', '--format=%(refname)', 'refs/superego/out').split():
            git(cwd, 'update-ref', '-d', ref)
        for n, tip in enumerate(repo['commits']):
            git(cwd, 'update-ref', f'refs/superego/out/{n}', tip)
    print(json.dumps({'made': made}))
except Changed as changed:
    print(json.dumps({'changed': str(changed)}))
except OSError as error:
    print(json.dumps({'error': f"couldn't read {error.filename}: {error.strerror}"}))
except SystemExit as error:
    print(json.dumps({'error': str(error)}))
