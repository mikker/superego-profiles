#!/usr/bin/env bash
# This Box becomes a Superego machine: its daemon installed as a service that outlives logouts and reboots, and
# started. Its data folder (and so its machine id) is made now, never before: no template has one.
#
# The provider runs this with no login session, so systemd's user manager (lingering is on) is found by
# XDG_RUNTIME_DIR. Cubicle gives a service the Box's environment only through `cubicle-env -- COMMAND`: the service's
# command is wrapped so by a drop-in, its own unit left as Superego wrote it.
set -euo pipefail
exec 2>&1
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
if [[ -z ${DBUS_SESSION_BUS_ADDRESS:-} && -S $XDG_RUNTIME_DIR/bus ]]; then export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"; fi
superego daemon install
echo "==> Daemon installed"
units="$HOME/.config/systemd/user"
unit=$(grep -l 'superego' "$units"/*.service 2> /dev/null | head -n 1 || true)
wrapper=$(command -v cubicle-env || true)
if [[ -z $unit ]]; then
  echo "cloud-machines: no Superego service unit in $units: its daemon won't get the environment's variables"
elif [[ -z $wrapper ]]; then
  echo "cloud-machines: no cubicle-env here: Superego's daemon won't get the environment's variables"
else
  command=$(sed -n 's/^ExecStart=//p' "$unit" | head -n 1)
  name=$(basename "$unit")
  mkdir -p "$units/$name.d"
  printf '[Service]\nExecStart=\nExecStart=%s -- %s\n' "$wrapper" "$command" > "$units/$name.d/cubicle-env.conf"
  systemctl --user daemon-reload
  systemctl --user restart "$name"
  echo "==> $name runs with the Box's environment (cubicle-env)"
fi
