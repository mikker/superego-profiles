# All that would go with this machine and isn't its conversations, in the repositories named: every branch and tag (and
# any other ref but those copied here from elsewhere), every worktree with what it has out and each file it has that
# isn't committed, by its contents' hash, every stash, and what a merge or rebase half done has. One line of JSON
# (repo.py's), or `{"error"}`: where it couldn't be read. What git ignores isn't in it; what can't be committed from here
# says why (`stuck`): a repository inside a worktree, or a submodule, with work of its own; conflicts; files hidden from git.
#
# Args: `--projects` for those of every project here as well, as Superego keeps them (its file: this is asked when it no
# longer runs too); then each repository, from home or absolute.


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


try:
    names = sys.argv[1:]
    said = {}
    if names[:1] == ['--projects']:
        said['projects'] = projects()
        folders = [os.path.relpath(p, HOME) if (p + '/').startswith(HOME + '/') else p for project in said['projects'] for p in project['paths']]
        names = list(dict.fromkeys(names[1:] + folders))
        # A project's folder that's no repository has nothing git keeps: said, so it isn't taken for nothing.
        said['plain'] = [n for n in names if there(os.path.join(HOME, n)) and not there(os.path.join(HOME, n, '.git'))]
        names = [n for n in names if n not in said['plain']]
    print(json.dumps({**said, 'repos': [of(name) for name in names]}, sort_keys=True))
except OSError as error:
    print(json.dumps({'error': f"couldn't read {error.filename}: {error.strerror}"}))
except SystemExit as error:
    print(json.dumps({'error': str(error)}))
