# Put before the scripts that install packages, as they are sent.
step() { echo "==> $*"; }
export DEBIAN_FRONTEND=noninteractive

# apt-get, once no other holds one of its locks: apt's own waiting covers dpkg's lock alone, not those of its lists and
# downloads, which it fails on at once. Asked again while one is held, for 5 minutes; anything else (a mirror that
# dropped a download), three times in all.
apt() {
  local said tries=0 since=$SECONDS limit=${CLOUD_MACHINES_APT_WAIT:-300}
  said=$(mktemp)
  while :; do
    if sudo apt-get -qq -o DPkg::Lock::Timeout=180 -o Acquire::Retries=3 "$@" 2>&1 | tee "$said"; then rm -f "$said"; return 0; fi
    if grep -qE 'Could not get lock|Unable to (lock|acquire)' "$said"; then
      if ((SECONDS - since >= limit)); then step "Gave up: another apt held its lock for $limit seconds"; break; fi
      step "Another apt is at work here: waiting for it"
    elif ((++tries >= 3)); then break
    fi
    sleep 5
  done
  rm -f "$said"
  return 1
}

# GitHub's own package of gh, newer than Debian's: /usr/bin/gh. The key its packages are signed with is fetched over HTTPS.
install_gh() {
  [[ -x /usr/bin/gh ]] && return 0
  step "gh"
  local key=/usr/share/keyrings/githubcli-archive-keyring.gpg
  curl -fsSL --retry 3 --max-time 60 https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo tee "$key" > /dev/null || return 1
  sudo chmod go+r "$key"
  echo "deb [arch=$(dpkg --print-architecture) signed-by=$key] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list > /dev/null || return 1
  apt update && apt install -y --no-install-recommends gh
}
