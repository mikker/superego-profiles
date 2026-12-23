#!/usr/bin/env bash
# What a checkout has that isn't landed: branches whose work is in neither its base branch (the one pushed to it) nor
# a mirror of another machine's main (refs/superego/mirrors/*), and worktrees with uncommitted changes; and how many
# people are logged in over ssh with a terminal (Superego's own link has none). One line of JSON:
# {"branches": [...], "dirty": [...], "sessions": n}. Args: the checkout (from home), its base branch.
set -uo pipefail
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
repo="$HOME/$1" base=${2:-main}
# A remote terminal (pts/…): Cubicle's machines have a console of their own always signed in (tty1), nobody at it.
sessions=$(who 2> /dev/null | awk '$2 ~ /^pts\// { n++ } END { print n + 0 }')
if ! cd "$repo" 2> /dev/null || ! git rev-parse --git-dir > /dev/null 2>&1; then echo "{\"branches\":[],\"dirty\":[],\"sessions\":$sessions}"; exit 0; fi
mapfile -t bases < <(git for-each-ref --format='%(refname)' "refs/heads/$base" refs/heads/main refs/heads/master refs/superego/mirrors)
branches=() dirty=()
while IFS= read -r branch; do
  [[ $branch == "$base" || $branch == main || $branch == master ]] && continue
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
s, n = int(sys.argv[1]), int(sys.argv[2])
print(json.dumps({"branches": sys.argv[3:3 + n], "dirty": sys.argv[3 + n:], "sessions": s}))' "$sessions" "${#branches[@]}" "${branches[@]}" "${dirty[@]}"
