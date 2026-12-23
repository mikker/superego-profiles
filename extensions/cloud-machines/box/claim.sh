#!/usr/bin/env bash
# Marks a Box as one cloud-machines made, by its id: the setup and resume runners refuse to run anywhere without it.
# Run on every Box it makes, templates' clones too (whose copy names the Box the template was taken from). And notes
# what runs on a machine nothing was installed on yet (a template's clone has that from its first): what runs besides,
# later, is a setup's (quiet.sh).
set -euo pipefail
state="$HOME/.superego-cloud"
mkdir -p "$state"
if [[ ! -e $state/units && ! -e $state/superego ]] && command -v systemctl > /dev/null; then
  systemctl list-units --type=socket,timer,path,service --state=active,running --plain --no-legend | awk '{ print $1 }' > "$state/units"
fi
printf '%s\n' "$1" > "$state/box"
echo "claimed $1"
