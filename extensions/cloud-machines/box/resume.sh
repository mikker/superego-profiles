#!/usr/bin/env bash
# A project's .agents/resume, as Amp runs it after a machine is activated and after every wake: waited for up to
# <wait> seconds, then left to carry on (what it starts keeps running). Its output: ~/.superego-cloud/logs/resume.log.
# Prints `none`, `running` or `exit <code>`, then the log's end. With `check`, only says how the last one stands.
# Args: the checkout (from home), the wait in seconds or `check`.
set -uo pipefail
exec 2>&1
# guard.sh is put before this as it's sent: without it, nothing runs.
declare -F cloud_machines_guard > /dev/null || { echo "cloud-machines: refused: no guard"; exit 97; }
cloud_machines_guard
repo="$HOME/$1" wait=${2:-10}
logs="$HOME/.superego-cloud/logs"
log="$logs/resume.log" status="$logs/resume.status"
mkdir -p "$logs"
say() {
  if [[ -s $status ]]; then echo "exit $(< "$status")"; elif [[ -e $status ]]; then echo running; else echo none; fi
  tail -c 4000 "$log" 2> /dev/null || true
}
if [[ $wait == check ]]; then say; exit 0; fi
cd "$repo" || { echo "cloud-machines: no checkout at $repo"; exit 98; }
if [[ ! -x .agents/resume ]]; then rm -f "$status"; echo none; exit 0; fi
: > "$status"
setsid bash -c '.agents/resume > "$1" 2>&1 < /dev/null; echo $? > "$2"' resume "$log" "$status" < /dev/null > /dev/null 2>&1 &
for ((i = 0; i < wait * 10; i++)); do
  [[ -s $status ]] && break
  sleep 0.1
done
say
