#!/usr/bin/env bash
# Keeps a Box awake while Superego's agents work there: a command running through the provider's API counts as
# activity, which an agent's own work and traffic don't. Ends once no thread here has been working for <quiet>
# seconds, so the Box can sleep. Started (and started again) from the user's daemon; needs nothing of theirs here.
# Args: quiet seconds, seconds between looks, seconds Superego there has to answer (20).
set -uo pipefail
exec 2>&1
quiet=${1:-90} every=${2:-15} answer=${3:-20}
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin"
working() {
  # A daemon that doesn't answer counts as nothing working: it can't keep the Box awake for hours.
  { timeout "$answer" superego threads --json; timeout "$answer" superego threads --snoozed --json; } 2> /dev/null | python3 -c '
import json, sys
text, at, n = sys.stdin.read(), 0, 0
decoder = json.JSONDecoder()
while True:
    while at < len(text) and text[at].isspace(): at += 1
    if at >= len(text): break
    threads, at = decoder.raw_decode(text, at)
    n += sum(1 for t in threads if (t.get("status") or {}).get("state") == "working")
print(n)' 2> /dev/null || echo 0
}
idle=0 said=
while :; do
  now=$(working)
  if ((now > 0)); then
    idle=0
    [[ $said == working ]] || { echo "working: $now"; said=working; }
  else
    [[ $said == quiet ]] || { echo "quiet"; said=quiet; }
    if ((idle >= quiet)); then echo "nothing working for ${quiet}s"; exit 0; fi
    idle=$((idle + every))
  fi
  sleep "$every"
done
