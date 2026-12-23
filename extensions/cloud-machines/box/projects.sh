#!/usr/bin/env bash
# The projects on this machine, as Superego here has them: JSON, one list, each with its folders (`paths`).
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin"
superego project list --json
