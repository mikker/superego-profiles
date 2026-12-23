#!/usr/bin/env bash
# What a cloud machine has before Superego, idempotent: the basics a project's .agents/setup may assume, as Amp's base
# machine has them (git, node, npm, pnpm, yarn, bun, python, uv, ripgrep, jq, unzip, lsof, build tools), mise for the
# rest, and an empty checkout to push Superego into (~/.superego-cloud/superego). No Docker, Chromium or Nix: a project's setup installs those.
set -euo pipefail
exec 2>&1
step() { echo "==> $*"; }
export DEBIAN_FRONTEND=noninteractive

packages=(build-essential pkg-config ca-certificates curl wget git openssh-client unzip zip zstd xz-utils jq ripgrep lsof
  # The user manager's bus: setup's transient unit (systemd-run --user) needs it, and Debian's cloud image has none.
  dbus-user-session
  tmux procps sqlite3 python3 python3-pip python3-venv fzf vim-tiny ffmpeg imagemagick
  # What mise needs to build a Ruby (rbenv's list): Rails projects install Ruby that way.
  libssl-dev libyaml-dev libffi-dev zlib1g-dev libreadline-dev libgmp-dev)
missing=()
for package in "${packages[@]}"; do
  [[ $(dpkg-query -W -f='${db:Status-Status}' "$package" 2> /dev/null) == installed ]] || missing+=("$package")
done
if ((${#missing[@]})); then
  step "System packages: ${missing[*]}"
  # A machine just booted may be at its own apt run (waited for), and a mirror may drop a download (tried again).
  apt=(sudo apt-get -qq -o DPkg::Lock::Timeout=180 -o Acquire::Retries=3)
  "${apt[@]}" update
  "${apt[@]}" install -y --no-install-recommends "${missing[@]}"
fi

step "mise"
[[ -x $HOME/.local/bin/mise ]] || curl -fsSL https://mise.run | sh
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"

step "Node, pnpm, Bun and uv"
mise use -g --quiet node@lts pnpm@latest bun@latest uv@latest
# Global npm packages (`npm install -g cf`) land on PATH whatever Node mise picks later.
npm config set prefix "$HOME/.local"
command -v yarn > /dev/null || npm install -g --silent yarn

step "PATH for login shells"
sudo tee /etc/profile.d/superego-cloud.sh > /dev/null << 'PROFILE'
case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH" ;;
esac
export PATH
PROFILE
# Its user's services (the Superego daemon, setup's transient units) run without anyone logged in.
sudo loginctl enable-linger "$(id -un)"
# Its bus, installed just now, isn't there until its socket is started (a boot does it from then on).
if [[ -z ${CLOUD_MACHINES_NO_SYSTEMD:-} ]]; then
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  for _ in $(seq 20); do systemctl --user daemon-reload 2> /dev/null && break; sleep 0.5; done
  systemctl --user start dbus.socket
fi

step "A checkout to push Superego into, apart from projects' (~/dev)"
superego="$HOME/.superego-cloud/superego"
mkdir -p "$superego"
[[ -d $superego/.git ]] || git -C "$superego" init -q -b main
git -C "$superego" config receive.denyCurrentBranch updateInstead
echo "==> Base ready"
