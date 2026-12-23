# Cloud machines extension for Superego

Cloud VMs as ordinary Superego machines: made for a project (or none), prepared with the repository's own
`.agents/setup` (Amp's convention, unmodified), asleep when nothing works there, woken when you want them. The only
provider so far is [Cubicle](https://cubicle.sh): its HTTP API with your org API key for control, your own ssh key
(registered with Cubicle) for the connection, as with any other machine.

## Setup

- **Settings → Cloud machines**: a Cubicle org API key with write scope (kept in Superego's secret store), how many
  minutes with nothing working before a machine sleeps (5), and where your Superego checkout is (`~/dev/superego`:
  a Box gets Superego from its `main`, pushed over ssh; nothing on the Box needs GitHub).
- Your ed25519 key registered with Cubicle (`cubicle keys add`): Superego reaches a Box at `<box-id>@ssh.cubicle.sh`.
- Open **Cloud machines** at the foot of the sidebar.

## What it does

- **New**: a project (or none), a name, a size, a Cubicle environment (its variables reach the Box's login shells,
  commands and so the daemon; the choice is remembered per project), and whether to save a template after setup. The
  steps are shown as they go: the Box (from the best template there is), claiming it, the basics, Superego, the
  checkout pushed, `.agents/setup`, Superego's daemon started and added as a machine, the project joined there,
  `.agents/resume`. A step that fails pauses the Box (nothing billed) and offers Retry (from that step) or Delete.
- **Labels**: every Box it makes carries `superego-cloud-machines=<this machine's id>`. It lists, sleeps, wakes, runs
  commands in and deletes only those; a snapshot only if it's one of its own templates.
- **Sleep**: Cubicle's idle timer is on (the setting). Cubicle doesn't count an agent's own work as activity, so while
  a thread there works, a command run through Cubicle's API keeps the Box awake (`box/keep-awake.sh`: it ends once
  nothing has worked there for 90s, and is started again if it reaches its 12-hour limit). Once nothing works, nothing
  waits on you, and no lane that finished has gone unread for less than 10 minutes, the machine is disabled in Superego
  (so its reconnect doesn't wake the Box) and the Box paused, its memory kept. A Box that slept on its own is disabled
  too, unless what it was last seen doing holds it up.
- **Wake**: Wake, or opening a thread of the machine: the Box started, the machine enabled, `.agents/resume` run.
- **Lanes**: Lead's lanes run there as on any machine. One that finishes while your computer sleeps is still there when
  it wakes: the machine is never disabled before a finished lane has been seen by this daemon for a grace period.
- **Deletion**: Cubicle deletes a pay-as-you-go Box paused for 14 days. A sleeping machine with unlanded branches or
  uncommitted worktrees is warned about three days before. Delete says what isn't landed before it goes.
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
lane's worktree needs it), tmux, procps, sqlite3, python3 with pip and venv; mise; Node (LTS), npm (global packages go
to `~/.local`, on PATH), pnpm, Yarn, Bun and uv through mise; and Superego, not started. Not there: Docker, Chromium,
Nix, gh: a project's setup installs what it needs.

## Templates

A snapshot of a Box's disk after it was prepared, so the next one starts there (disk only, made on a Box that never
ran a Superego daemon, so it holds no machine's identity):

- **Base**: the basics and Superego, saved by the first machine at each Superego commit.
- **A project's**, only if you choose it for the project: saved after a setup that succeeded, keyed by the project,
  its `.agents/setup` and the Superego commit. **What setup wrote into the checkout is in it** (10er's writes
  `config/master.key`), and in every machine made from it: the New dialog says so where you choose it.
- A new machine starts from this project's template at this Superego, else the base, else older ones; setup runs on top
  unless the template was made from the same commit and setup.
- Cubicle's pay-as-you-go allows 3 snapshots. A new template replaces its own family's (the project's, or the base),
  then base templates of older Superego commits; never another project's template, never a snapshot it didn't make.
  When there's no room, the machine says the template wasn't saved, and why.
- Refreshing is yours: **Rebuild** makes it again now on a small builder Box (a template's clones are never smaller),
  deleted after.

## Not yet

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

Against the real API (spends a few cents; deletes what it made):

```sh
CUBICLE_LIVE_KEY=cbk_… superego extension test "$PWD/cubicle.live.test.ts" --timeout 900
```
