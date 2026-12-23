#!/usr/bin/env bash
# What a checkout has that isn't landed: branches whose work is in neither main nor a mirror of another machine's main
# (refs/superego/mirrors/*), and worktrees with uncommitted changes. One line of JSON: {"branches": [...], "dirty": [...]}.
# Args: the checkout (from home).
set -uo pipefail
repo="$HOME/$1"
if ! cd "$repo" 2> /dev/null || ! git rev-parse --git-dir > /dev/null 2>&1; then echo '{"branches":[],"dirty":[]}'; exit 0; fi
mapfile -t bases < <(git for-each-ref --format='%(refname)' refs/heads/main refs/heads/master refs/superego/mirrors)
branches=() dirty=()
while IFS= read -r branch; do
  [[ $branch == main || $branch == master ]] && continue
  landed=
  for base in "${bases[@]}"; do
    if git merge-base --is-ancestor "refs/heads/$branch" "$base" 2> /dev/null; then landed=1; break; fi
  done
  [[ -n $landed ]] || branches+=("$branch")
done < <(git for-each-ref --format='%(refname:short)' refs/heads)
while IFS= read -r tree; do
  [[ -d $tree && -n $(git -C "$tree" status --porcelain 2> /dev/null) ]] && dirty+=("$tree")
done < <(git worktree list --porcelain | sed -n 's/^worktree //p')
python3 -c 'import json, sys
n = int(sys.argv[1])
print(json.dumps({"branches": sys.argv[2:2 + n], "dirty": sys.argv[2 + n:]}))' "${#branches[@]}" "${branches[@]}" "${dirty[@]}"
