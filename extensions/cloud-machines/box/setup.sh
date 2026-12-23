#!/usr/bin/env bash
# A project's .agents/setup, as Amp runs it: from the repository's root, with the Box's environment (its variables),
# PATH as a login shell has it and SUPEREGO_CLOUD=1; stopped after <limit> seconds (20 minutes), and every process it
# leaves running stopped when it ends (`&`, nohup, setsid, daemons a tool started), except what systemd owns
# (`sudo systemctl enable --now postgresql`). Its output goes to stdout and ~/.superego-cloud/logs/setup.log.
# Args: the checkout (from home), the limit in seconds. Exit: setup's; 97 refused here; 98 no checkout; 96 not executable.
set -uo pipefail
exec 2>&1
# guard.sh is put before this as it's sent: without it, nothing runs.
declare -F cloud_machines_guard > /dev/null || { echo "cloud-machines: refused: no guard"; exit 97; }
cloud_machines_guard
repo="$HOME/$1" limit=${2:-1200}
cd "$repo" || { echo "cloud-machines: no checkout at $repo"; exit 98; }
if [[ ! -e .agents/setup ]]; then echo "cloud-machines: no .agents/setup"; exit 0; fi
if [[ ! -x .agents/setup ]]; then echo "cloud-machines: .agents/setup isn't executable: chmod +x it and commit that"; exit 96; fi
logs="$HOME/.superego-cloud/logs"
mkdir -p "$logs"
log="$logs/setup.log"
: > "$log"
started=$SECONDS
if [[ -z ${CLOUD_MACHINES_NO_SYSTEMD:-} ]] && command -v systemd-run > /dev/null && systemd-run --user --quiet --wait --collect true > /dev/null 2>&1; then
  # A transient unit: when setup's main process ends, systemd stops everything left in its cgroup.
  echo "cloud-machines: running .agents/setup in a transient systemd unit" | tee -a "$log"
  vars=()
  while IFS= read -r name; do vars+=("--setenv=$name"); done < <(compgen -e)
  systemd-run --user --quiet --wait --pipe --collect --same-dir -p RuntimeMaxSec="$limit" "${vars[@]}" .agents/setup < /dev/null 2>&1 | tee -a "$log"
  code=${PIPESTATUS[0]}
else
  # No user systemd: its own session, and whatever is still in that session after, stopped. Its output goes to the
  # log (what it leaves running may hold it open), followed from there until it ends.
  echo "cloud-machines: running .agents/setup in a session of its own" | tee -a "$log"
  session=$(mktemp)
  setsid --wait bash -c 'echo $$ > "$1"; exec timeout -k 10 "$2" .agents/setup' setup "$session" "$limit" < /dev/null >> "$log" 2>&1 &
  runner=$!
  tail -n +1 -f --pid="$runner" "$log" &
  follower=$!
  wait "$runner"
  code=$?
  sid=$(< "$session")
  rm -f "$session"
  if [[ $sid =~ ^[0-9]+$ ]]; then pkill -KILL -s "$sid" 2> /dev/null || true; fi
  wait "$follower"
fi
took=$((SECONDS - started))
if ((took >= limit)); then echo "cloud-machines: setup stopped after $((limit / 60)) minutes" | tee -a "$log"; fi
echo "cloud-machines: setup exited $code after ${took}s" | tee -a "$log"
exit "$code"
