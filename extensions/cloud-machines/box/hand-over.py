# Before a machine goes: what isn't committed in the worktrees named is, on what each has out (those files alone, as the
# user was shown them: no hooks, no signing), and commits no branch or tag holds are given a name to be fetched by
# (refs/superego/out/<n>). Reads ~/.superego-cloud/hand-over.json:
#   { "message", "commit": [{ "path", "add": [file…] }], "out": [{ "dir", "commits": [commit…] }] }
import json, os, subprocess

HOME = os.path.expanduser('~')
with open(os.path.join(HOME, '.superego-cloud', 'hand-over.json')) as f:
    plan = json.load(f)
ENV = {**os.environ, 'GIT_LITERAL_PATHSPECS': '1', 'GIT_EDITOR': 'true', 'GIT_TERMINAL_PROMPT': '0'}


def git(cwd, *args, ok=(0,), input=None):
    ran = subprocess.run(['git', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', *args], cwd=cwd, env=ENV, input=input, stdout=subprocess.PIPE)
    if ran.returncode not in ok:
        raise SystemExit(f"git {args[0]} exited {ran.returncode} in {cwd}")
    return ran


for tree in plan['commit']:
    path = tree['path']
    if tree['add']:
        git(path, 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul', input=b'\0'.join(os.fsencode(p) for p in tree['add']))
    merging = git(path, 'rev-parse', '--verify', '--quiet', 'MERGE_HEAD', ok=(0, 1)).returncode == 0
    if git(path, 'diff', '--cached', '--quiet', '--ignore-submodules=none', ok=(0, 1)).returncode == 0 and not merging:
        continue
    named = [] if git(path, 'config', 'user.email', ok=(0, 1)).stdout.strip() else ['-c', 'user.name=Superego', '-c', 'user.email=superego@localhost']
    git(path, *named, 'commit', '--quiet', '--no-verify', '-m', plan['message'])
for repo in plan['out']:
    cwd = os.path.join(HOME, repo['dir'])
    for ref in git(cwd, 'for-each-ref', '--format=%(refname)', 'refs/superego/out').stdout.decode().split():
        git(cwd, 'update-ref', '-d', ref)
    for n, commit in enumerate(repo['commits']):
        git(cwd, 'update-ref', f'refs/superego/out/{n}', commit)
print('handed over')
