#!/usr/bin/env bash
# Marks a Box as one cloud-machines made, by its id: the setup and resume runners refuse to run anywhere without it.
# Run on every Box it makes, templates' clones too (whose copy names the Box the template was taken from).
set -euo pipefail
mkdir -p "$HOME/.superego-cloud"
printf '%s\n' "$1" > "$HOME/.superego-cloud/box"
echo "claimed $1"
