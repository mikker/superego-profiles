#!/usr/bin/env bash
# The checkout ~/<dir> taken into the project the user's computer has it in, by Superego here: what project.join takes
# was put in ~/.superego-cloud/join.json. Superego may be starting: tried for a minute.
set -uo pipefail
exec 2>&1
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin"
file="$HOME/.superego-cloud/join.json"
for ((i = 0; i < 10; i++)); do
  if superego do project.join --params "$(cat "$file")" > /dev/null; then rm -f "$file"; echo joined; exit 0; fi
  sleep 3
done
exit 1
