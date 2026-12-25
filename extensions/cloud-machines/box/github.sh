#!/usr/bin/env bash
# git and gh here asking the user's computer for GitHub access as each is run (github.py), and a line for the agents that
# work here on whether they have it. Nothing secret comes with this or is left by it. Run as a machine is made, after
# whatever its project's setup and environment brought: a credential helper, an ssh key or a gh of theirs stays as it is,
# and is what's used. Run again when what's said changes. Says `ready`; `old`, when Superego here can't ask yet; `no-gh`,
# when there's no gh to run.
# Args: github.py, the line for the agents, the line when Superego here is too old.
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin"
state="$HOME/.superego-cloud" line=$2
mkdir -p "$state" "$HOME/.local/bin" "$HOME/.agents"
printf '%s\n' "$1" > "$state/github.new"
chmod 755 "$state/github.new"
mv -f "$state/github.new" "$state/github"

# An older Superego takes a word it doesn't know for a folder to start a thread in: it's never asked.
if [[ $(superego --help 2> /dev/null) == *ask-home* ]]; then : > "$state/ask-home"; else rm -f "$state/ask-home"; line=$3; fi

ours="!'$state/github' git"
config() { git config --global "$@"; }
config --unset-all credential.https://github.com.helper 'superego-cloud/github' || true
config --add credential.https://github.com.helper "$ours"
# Told which repository it's for, it asks for that one.
config credential.https://github.com.useHttpPath true
config --get push.autoSetupRemote > /dev/null || config push.autoSetupRemote true

# An address for ssh goes over HTTPS, unless there's an ssh of theirs to use.
brought() {
  [[ -n ${GIT_SSH_COMMAND:-} ]] || config --get core.sshCommand > /dev/null && return 0
  grep -qis 'github\.com' "$HOME/.ssh/config" && return 0
  grep -qls 'PRIVATE KEY' "$HOME"/.ssh/* 2> /dev/null
}
config --unset-all url.https://github.com/.insteadOf '^(git@github\.com:|ssh://git@github\.com/)$' || true
if ! brought; then
  config --add url.https://github.com/.insteadOf git@github.com:
  config --add url.https://github.com/.insteadOf ssh://git@github.com/
fi

# A gh of theirs in this place is left there.
wrapper="$HOME/.local/bin/gh"
if [[ ! -e $wrapper && ! -L $wrapper ]] || grep -qs 'superego-cloud/github' "$wrapper"; then
  printf '#!/bin/sh\nexec "$HOME/.superego-cloud/github" gh "$@"\n' > "$wrapper"
  chmod 755 "$wrapper"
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

[[ -e $state/ask-home ]] && echo ready || echo old
"$state/github" which > /dev/null || echo no-gh
