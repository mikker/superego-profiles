#!/usr/bin/env bash
# The checkout ~/<dir> on <branch> at <commit> (pushed to refs/superego/from), whatever was checked out there before (a
# template's other branch, at another commit); and <base>, the branch it was on where it came from, at the same commit.
# With `check`, only whether it still is (a setup may have moved it). Exit 1: it isn't.
# Args: dir (from home), commit, branch, base or '', `check` or nothing.
set -euo pipefail
cd "$HOME/$1"
commit=$2 branch=$3 base=$4
if [[ ${5:-} != check ]]; then
  git -c core.hooksPath=/dev/null checkout -q -f -B "$branch" "$commit"
  if [[ -n $base && $base != "$branch" ]]; then git update-ref "refs/heads/$base" "$commit" || echo "no branch $base beside $branch"; fi
  git update-ref -d refs/superego/from
fi
now=$(git symbolic-ref --quiet --short HEAD || echo 'no branch')
at=$(git rev-parse HEAD)
echo "$now at $at"
[[ $now == "$branch" && $at == "$commit" ]]
