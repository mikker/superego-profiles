#!/usr/bin/env bash
# The user's own files, put in ~/.superego-cloud/copies.tgz, each at its place from home; the archive gone after.
set -euo pipefail
file="$HOME/.superego-cloud/copies.tgz"
tar -xzf "$file" -C "$HOME" --no-same-owner
rm -f "$file"
echo copied
