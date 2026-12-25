# All that would go with this machine and isn't its conversations, in the repositories named: every branch and tag (and
# any other ref but those copied here from elsewhere), every worktree with what it has out and each file it has that
# isn't committed, by its contents' hash, every stash, and what a merge or rebase half done has. One line of JSON
# (repo.py's), or `{"error"}`: where it couldn't be read. What git ignores isn't in it; what can't be committed from here
# says why (`stuck`): a repository inside a worktree, or a submodule, with work of its own; conflicts; files hidden from git.
#
# Args: `--projects` for those of every project here as well, as Superego keeps them (its file: this is asked when it no
# longer runs too); then each repository, from home or absolute.
try:
    print(inventory(sys.argv[1:]))
except OSError as error:
    print(json.dumps({'error': f"couldn't read {error.filename}: {error.strerror}"}))
except SystemExit as error:
    print(json.dumps({'error': str(error)}))
