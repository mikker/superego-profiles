#!/usr/bin/env bash
# A checkout to push a project into: ~/<dir>, on <branch>, taking pushes to the branch it has out (updateInstead), its
# origin the project's (no credentials: pushing from here is the user's business), and git's identity the user's.
# Args: dir (from home), branch, origin URL or '', user.name or '', user.email or ''.
set -euo pipefail
dir="$HOME/$1" branch=$2 origin=$3 name=$4 email=$5
mkdir -p "$dir"
[[ -d $dir/.git ]] || git -C "$dir" init -q -b "$branch"
git -C "$dir" config receive.denyCurrentBranch updateInstead
if [[ -n $origin ]]; then
  if git -C "$dir" remote get-url origin > /dev/null 2>&1; then git -C "$dir" remote set-url origin "$origin"; else git -C "$dir" remote add origin "$origin"; fi
fi
if [[ -n $name ]]; then git config --global user.name "$name"; fi
if [[ -n $email ]]; then git config --global user.email "$email"; fi
echo "$dir"
