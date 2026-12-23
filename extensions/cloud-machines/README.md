# Cloud machines extension for Superego

Cloud VMs as ordinary Superego machines: made for a project (or none), prepared with the repository's own
`.agents/setup` (Amp's convention, unmodified), asleep when nothing works there, woken when you want them. The only
provider so far is [Cubicle](https://cubicle.sh): its HTTP API with your org API key for control, your own ssh key
(registered with Cubicle) for the connection, as with any other machine.

## Setup

- **Settings → Cloud machines**: a Cubicle org API key with write scope (kept in Superego's secret store), how many
  minutes with nothing working before a machine sleeps (5), and which Superego a Box gets: the newest release, or with
  **Superego from source** on, the `main` of your checkout (`~/dev/superego`). Either is pushed from this computer over
  ssh, so nothing on the Box needs GitHub; the release is fetched here with your own git sign-in (`gh auth setup-git`)
  and kept in `~/.superego/extensions/cloud-machines/superego.git`. A machine keeps the one it was made with.
- Your ed25519 key registered with Cubicle (`cubicle keys add`): Superego reaches a Box at `<box-id>@ssh.cubicle.sh`.
  Superego connects in the background, so a key behind an agent that locks (1Password) fails while it's locked: give
  `ssh.cubicle.sh` a key file of its own in `~/.ssh/config`, above any `Host *` (`IdentityFile`, `IdentityAgent none`).
  Before the first connection, the gateway's host key (from Cubicle's API) is added to `~/.ssh/known_hosts`; a
  different key there already stops it, saying so, and is never replaced.
- **A model sign-in on each machine.** A fresh machine has none: sign in there (Settings → Models & Providers, with
  it selected). Its row says so until it has one.
- Open **Cloud machines** at the foot of the sidebar.

## What it does

- **New**: a project (or none), a name, a size, a Cubicle environment (its variables reach the Box's login shells,
  commands and so the daemon; the choice is remembered per project), and whether to save a template after setup. The
  steps are shown as they go: the Box (from the best template there is), claiming it, the basics, Superego, the
  checkout pushed, `.agents/setup`, Superego's daemon started and added as a machine, the project joined there,
  `.agents/resume`. A step that fails disables the machine (so Superego's reconnect can't start its Box again),
  pauses the Box (nothing billed) and offers Retry (from that step, taking up the same Box) or Delete. Cubicle's
  refusals say what to do (no room right now: Retry later; billing; plan limits).
- **Environment**: its variables reach login shells and commands there, and Superego's daemon, which
  reads its login shell's as it starts. A variable changed later reaches it once it's restarted.
  Of its variables only the names are read here (Cubicle lists them without the values of those marked secret; the
  value of one that isn't is dropped as it arrives).
- **Labels**: every Box it makes carries `superego-cloud-machines=<this machine's id>`. It lists, sleeps, wakes, runs
  commands in and deletes only those; a snapshot only if it's one of its own templates.
- **Sleep**: Cubicle's idle timer is on (the setting). Cubicle doesn't count an agent's own work as activity, so while
  a thread there works, a command run through Cubicle's API keeps the Box awake (`box/keep-awake.sh`: it ends once
  nothing has worked there for 90s, and is started again if it reaches its 12-hour limit). Once nothing works, nothing
  waits on you, no lane that finished has gone unread for less than 10 minutes, no lane's branch has waited less than
  2 hours to be landed, and nobody is logged in there over ssh, the machine is disabled in Superego (so its reconnect
  doesn't wake the Box) and the Box paused, its memory kept (Superego's terminals and processes there carry on after a
  wake). A Box that slept on its own is disabled too, unless what it was last seen doing holds it up.
- **Wake**: Wake, or opening a thread of the machine: the Box started, the machine enabled, `.agents/resume` run.
- **Lanes**: Lead's lanes run there as on any machine, whichever computer's lead started them. One that finishes while
  your computer sleeps is still there when it wakes: the machine is never disabled before a finished lane has been
  seen by this daemon for a grace period, and it stays up while the lane's branch waits to be landed, for at most two
  hours; then it sleeps, its row saying a branch waits (Wake it to land).
- **Deletion**: Cubicle deletes a pay-as-you-go Box paused for 14 days. Started and paused again, it has 14 days
  from then (checked live; pausing one that's paused changes nothing, and the date is said some seconds after a pause). A sleeping machine with unlanded branches or
  uncommitted worktrees, or whose work wasn't checked before it slept, is warned about three days before. Delete says
  what isn't landed (and as of when), and what works or waits on you there, before it goes.
- **Cost**: each machine's cost so far, estimated from the time it was seen awake at Cubicle's rate for its size.

## Project bootstrap (`.agents/setup`, `.agents/resume`)

As [Amp's orbs](https://ampcode.com/docs/orbs/customizing) run them, so the same files work in both:

- `.agents/setup` (executable, optional) runs from the repository root when a machine is made for the project, and
  with Run setup again. It may run more than once. It gets the environment's variables, a login shell's PATH with
  `~/.local/bin`, and `SUPEREGO_CLOUD=1` (not `AMP_ORB`). It's stopped after 20 minutes; everything it leaves running
  is stopped when it ends (it runs in a transient systemd unit), except what systemd owns (`sudo systemctl enable --now
  postgresql`). Its output is streamed to the page (Setup log) and kept. A failure leaves the machine usable, marked
  "setup failed", and never saved as a template.
- `.agents/resume` (executable, optional) runs after the machine is made and after every wake: waited for 10 seconds,
  then left to carry on. A failure is a warning on the machine, not a stop.
- **Only on machines this extension made.** Both run only through Cubicle's API on a Box carrying this machine's label,
  and refuse to run anywhere without the mark it leaves on each Box it makes (`box/guard.sh`): never on your computer
  or a machine you added yourself.
- `.amp/services.yaml` isn't read yet.

### What every Box has (the base template)

`.agents/setup` scripts are written for Amp's base machine. Each Box starts with: build-essential and pkg-config
(native gems and modules), git, curl, wget, openssh-client, unzip, zip, zstd, xz, jq, ripgrep, lsof (archiving a
lane's worktree needs it), tmux, procps, sqlite3, fzf, vim, ffmpeg, ImageMagick, python3 with pip and venv; the
libraries mise needs to build Ruby (libssl, libyaml, libffi, zlib, readline, gmp); mise; Node (LTS), npm (global
packages go to `~/.local`, on PATH), pnpm, Yarn, Bun and uv through mise; and Superego in `~/.superego-cloud/superego`
(apart from projects, in `~/dev`), not started. Not there: Docker, Chromium, Nix, gh: a project's setup installs
what it needs. A database a setup starts survives it only if systemd owns it (`sudo systemctl enable --now
postgresql`, or `pg_ctlcluster`, which Debian hands to systemd); `.agents/resume` starts it again after a wake.

### Where what setup says is kept

Setup's output (which may echo what it was given) is in three places: Cubicle's command history, readable by every
member of your Cubicle organization for 7 days; `~/.superego-cloud/logs` on the Box, readable by its agents (left
out of templates); and this computer's `~/.superego/extensions/cloud-machines/logs` until the machine is deleted. An
`origin` with credentials in it (`https://x-access-token:…@`) goes to the Box without them.

## Templates

A snapshot of a Box's disk after it was prepared, so the next one starts there (disk only, made on a Box that never
ran a Superego daemon, so it holds no machine's identity):

- **Base**: the basics and Superego, saved by the first machine at each Superego commit.
- **A project's**, only if you choose it for the project: saved after a setup that succeeded, keyed by the project,
  its `.agents/setup` and the Superego commit. **It's the whole disk after setup**: what setup wrote into the checkout
  (10er's `config/master.key`) and beyond it (`~/.npmrc`, `~/.netrc`, `~/.config/gh`) is in it, in every machine made
  from it, and in reach of anyone in your Cubicle organization: the New dialog says so where you choose it. Shell
  history, logs and the git name and email cloud-machines sets are taken out first; what a setup wrote isn't guessed at.
- A new machine starts from this project's template at this Superego, else the base, else older ones; setup runs on top
  unless the template was made from the same commit and setup.
- Cubicle's pay-as-you-go allows 3 snapshots. A new template replaces its own family's (the project's, or the base),
  then base templates of older Superego commits; never another project's template, never a snapshot it didn't make.
  When there's no room, the machine says the template wasn't saved, and why.
- Refreshing is yours: **Rebuild** (asked first) makes it again now on a small builder Box (a template's clones are
  never smaller), deleted after. A rebuild that can't save fails, saying why, and deletes nothing first. **Delete**
  (asked first) removes one.

## Not yet

- A copied data folder (a restored backup) gives two daemons the same id, records and templates, both acting on the
  same Boxes.
- Snapshots that are pending or failed count against the quota as Cubicle counts them; a rebuild may say there's no
  room when one of them would have gone by itself.

- A lane's worktree has none of what setup made that git ignores (`node_modules`, `config/master.key`): run
  `.agents/setup` in it (it's safe to run again). A hook in Worktrees is the place to do that for every lane.
- Agent tools: none; lanes on fresh per-lane machines are a later step.
- `.amp/services.yaml`.

## Tests

Against a stand-in for Cubicle's API (`fake-cubicle.ts`, whose Boxes are folders here and whose commands run for real
in them, but for installing packages and Superego), a stand-in for the machines list, and the Box-side scripts run in
bash:

```sh
cd extensions/cloud-machines
superego extension test "$PWD"
```

The Box's scripts are Debian's (setsid, `tail --pid`, GNU timeout, bash 4, systemd): their own tests
(`scripts.test.ts`) run on Linux and are skipped elsewhere. Everything else runs on a Mac too: there the stand-in
Boxes run portable stand-ins of the runners (`fake-runners.ts`: the same arguments, guard, exit codes and logs). To
try that on Linux: `CM_AS_MAC=1 superego extension test "$PWD"` (stand-ins, setsid and timeout hidden from the Box's
PATH, the scripts' tests skipped).

Against the real API (spends a few cents; deletes what it made):

```sh
CUBICLE_LIVE_KEY=cbk_… superego extension test "$PWD/cubicle.live.test.ts" --timeout 1200
```

And the whole of it, some 10 minutes: a machine made, its templates, an agent at work there, asleep, woken, deleted:

```sh
CUBICLE_LIVE_KEY=cbk_… CM_SUPEREGO=~/dev/superego CM_ENVIRONMENT=<one with a model key> \
  superego extension test "$PWD/whole.live.test.ts" --timeout 2500
```

Each check of the first prints its answers (`live: …`): what `/v1/me` and the environments list say, what a command gets (its
environment, `XDG_RUNTIME_DIR`, whether `systemctl --user` works), whether a background process outlives
its command, the setup runner, a snapshot and its clone, and whether an idle ssh session keeps a Box awake.
