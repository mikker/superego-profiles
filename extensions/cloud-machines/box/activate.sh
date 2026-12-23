#!/usr/bin/env bash
# This Box becomes a Superego machine: its daemon installed as a service that outlives logouts and reboots, and
# started. Its data folder (and so its machine id) is made now, never before: no template has one.
#
# The provider runs this with no login session, so systemd's user manager (lingering is on) is found by
# XDG_RUNTIME_DIR. The daemon reads the Box's environment (its model keys) as it starts, from its login shell, which
# Cubicle gives it: checked live, a plain start of the service has them.
set -euo pipefail
exec 2>&1
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
# Just booted, or lingering just turned on, it takes a moment to come up.
for _ in $(seq 20); do
  [[ ! -S $XDG_RUNTIME_DIR/bus && $(loginctl show-user "$(id -un)" -p Linger --value 2> /dev/null) == yes ]] || break
  sleep 0.5
done
if [[ -z ${DBUS_SESSION_BUS_ADDRESS:-} && -S $XDG_RUNTIME_DIR/bus ]]; then export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"; fi
superego daemon install
echo "==> Daemon installed"
