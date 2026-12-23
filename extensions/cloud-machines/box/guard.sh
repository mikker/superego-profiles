# Put before the runners (setup.sh, resume.sh) as they are sent: they run a project's scripts only on a Box cloud-machines made and claimed (claim.sh), named
# by the command that runs them. Anywhere else (your computer, a machine you added yourself) there's no such mark.
cloud_machines_guard() {
  local marker="$HOME/.superego-cloud/box"
  if [[ -z ${SUPEREGO_CLOUD_BOX:-} || ! -f $marker || $(< "$marker") != "$SUPEREGO_CLOUD_BOX" ]]; then
    echo "cloud-machines: refused: this isn't a machine cloud-machines made"
    exit 97
  fi
}
export SUPEREGO_CLOUD=1
export PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
