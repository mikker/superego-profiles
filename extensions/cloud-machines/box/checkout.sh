#!/usr/bin/env bash
# A checkout to push a project into: ~/<dir>, its origin the project's (no credentials: pushing from here is the user's
# business), and git's identity the user's. Of what a template's checkout had, its files are left and its commit, on no
# branch: a branch, tag, stash or worktree of another thread's would be taken for this one's.
# Args: dir (from home), origin URL or '', user.name or '', user.email or ''.
set -euo pipefail
dir="$HOME/$1" origin=$2 name=$3 email=$4
mkdir -p "$dir"
[[ -d $dir/.git ]] || git -C "$dir" init -q -b main
cd "$dir"
git config receive.denyCurrentBranch updateInstead
if git rev-parse --quiet --verify HEAD > /dev/null; then git -c core.hooksPath=/dev/null checkout -q --detach; fi
git worktree list --porcelain | sed -n 's/^worktree //p' | tail -n +2 | while IFS= read -r tree; do
  git worktree remove --force --force "$tree" || true
done
git worktree prune
git for-each-ref --format='delete %(refname)' | git update-ref --no-deref --stdin
if [[ -n $origin ]]; then
  if git remote get-url origin > /dev/null 2>&1; then git remote set-url origin "$origin"; else git remote add origin "$origin"; fi
fi
if [[ -n $name ]]; then git config --global user.name "$name"; fi
if [[ -n $email ]]; then git config --global user.email "$email"; fi
echo "$dir"
