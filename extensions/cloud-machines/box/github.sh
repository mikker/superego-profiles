#!/usr/bin/env bash
# git and gh here asking the user's computer for GitHub access as each is run (github.py), and a line for the agents that
# work here on whether Superego gives any. Nothing secret comes with this or is left by it. Run as a machine is made, after
# whatever its project's setup and environment brought: a credential helper, an ssh of theirs or a gh of theirs stays as
# it is, and is what's used. Run again when what's switched on changes.
#
# With no repository switched on, git and gh here are as they'd be without this: what it had set up is taken away again.
# With any, github.com's credential helper and gh's stand-in are this user's; the rest is set in the checkouts of those
# repositories alone (github.py on).
#
# Says `off`; `ready`; `old`, when Superego here can't ask yet; `no-gh`, when there's no gh to run.
# Args: github.py, the line for the agents, the line when Superego here is too old, the machine's own checkout (from
# home) or '', the repositories that are on.
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin"
state="$HOME/.superego-cloud" helper=$1 line=$2 old=$3 checkout=$4
shift 4
mkdir -p "$state" "$HOME/.agents"
if (($#)); then
  mkdir -p "$HOME/.local/bin"
  printf '%s\n' "$helper" > "$state/github.new"
  chmod 755 "$state/github.new"
  mv -f "$state/github.new" "$state/github"
  # An older Superego takes a word it doesn't know for a folder to start a thread in: it's never asked.
  if [[ $(superego --help 2> /dev/null) == *ask-home* ]]; then : > "$state/ask-home"; said=ready; else rm -f "$state/ask-home"; line=$old said=old; fi
  "$state/github" on "$checkout" "$@"
else
  if [[ -e $state/github ]]; then "$state/github" off; rm -f "$state/github" "$state/ask-home"; fi
  said=off
fi

python3 - "$HOME/.agents/AGENTS.md" "$line" << 'LINE'
import os, re, sys
path, line = sys.argv[1:]
start, end = '<!-- superego-cloud: github -->', '<!-- /superego-cloud: github -->'
try:
    with open(path) as f: text = f.read()
except FileNotFoundError: text = ''
text = re.sub(r'\n*' + re.escape(start) + r'.*?' + re.escape(end) + r'\n?', '\n', text, flags=re.S).strip('\n')
with open(path + '.new', 'w') as f: f.write((text + '\n\n' if text else '') + f'{start}\n{line}\n{end}\n')
os.replace(path + '.new', path)
LINE

echo "$said"
if (($#)); then "$state/github" which > /dev/null || echo no-gh; fi
