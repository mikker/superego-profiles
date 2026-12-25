# Cloud machines extension for Superego

VMs to work on: one for a single thread, made where you start it (**New cloud VM**), or one you keep and use like any
other machine. Each is prepared with the repository's own `.agents/setup` (Amp's convention, unmodified), sleeps when
nothing works there, and wakes when you write to it. The only provider so far is [Cubicle](https://cubicle.sh): its HTTP
API with your organization's key for control, your own ssh key (registered with Cubicle) for the connection.

Superego runs the machines (it links to them, puts them to sleep, wakes, archives and deletes them, one thing at a time);
this extension makes them and answers for them: how one stands, start it, stop it, bring home what it has, delete it.

## Setup

- **Settings → Extensions & MCP → Cloud machines**: Cubicle's API key (an organization's, with write scope, kept in Superego's
  secret store under the provider's name), how long nothing works before a machine sleeps (5 minutes), and which Superego
  they get: the newest release, or with **Superego from source** on, the `main` of your checkout. Either is pushed from
  this computer over ssh, so nothing there needs GitHub; the release is fetched here with your own git sign-in (`gh auth
  setup-git`). It needs a Superego with extension API 5.97.
- Your ed25519 key registered with Cubicle (`cubicle keys add`): Superego reaches a VM at `<box-id>@ssh.cubicle.sh`. It
  connects in the background, so a key behind an agent that locks (1Password) fails while it's locked: give
  `ssh.cubicle.sh` a key file of its own in `~/.ssh/config`, above any `Host *` (`IdentityFile`, `IdentityAgent none`),
  and `ForwardAgent no`: logged in there by hand, your agent stays here.
  The gateway's host key (from Cubicle's API) is added to `~/.ssh/known_hosts` before the first connection; a different
  key there already stops it, saying so, and is never replaced.
- **Models** come from a Cubicle environment's variables (`OPENROUTER_API_KEY`), which reach everything that runs there. With
  one environment in the account, every project's VMs get that. With several, the first thread a project starts on a VM
  asks which, the last one used first, and until then the model menu is that one's. After that it's in the project's
  settings, with their size and whether a template is saved. No key of this computer's is ever copied.
- **Copied to new cloud VMs** (Settings): your global instructions, skills, profiles and this computer's instructions, each off
  until you turn it on. Plain files only: links aren't followed, and what looks like a credential by its name or its
  contents stays here (the machine's log says which). They're copied after every template is saved, so none has them.

## GitHub access

Agents on a VM can push branches and open pull requests, through a GitHub App of your own in each account whose
repositories they're to have, yours or an organization's. Off until you turn it on, for
each project; which is yours alone to do.

1. **Connect GitHub** (Settings → Cloud machines, or the page; or from a project's settings, for whose its repository is).
   Pick your own account or name an organization: your browser goes to GitHub, which asks you to confirm a private App there: contents and pull requests to write; metadata, checks, actions and commit statuses to read.
   Actions to read is so that an agent mending CI has the logs, which is every workflow run of the repository's, its logs and
   artifacts. Not workflows, not administration, no webhook. Its private key comes back to this computer, by a loopback address that's
   there only for that (15 minutes at most, its page shown once) and takes only the answer it sent off for, and goes in Superego's secret store, each account's its own. Do this
   on the computer the VMs are made from: a browser elsewhere is told so.
   In an organization, only its owners and those they let manage all its GitHub Apps can make one. GitHub shows anyone else a
   page not found and tells Superego nothing, so it's said beforehand, and while it's waited for. Putting an App on an organization's
   repositories is its owners' too.
2. **Choose repositories** on GitHub.
3. **GitHub access on cloud VMs** in the project's settings, a switch for each repository its checkouts here are of. It turns on
   the repository it names and no other: a checkout that joins the project later, or whose `origin` moves, is refused, with
   words for it, until it's turned on too. It says what's missing, if anything: an `origin` on github.com, the App on it. A kept VM has it for the project it was made for; for others you put on it, turn each repository on there too
   (its ··· on the page, GitHub access…): what a VM says is on it isn't taken for it.

On the VM, `git push` and `gh` then work from the thread's checkout: git has a credential helper for `https://github.com`
(in the checkouts of repositories that are on, ssh addresses go over HTTPS, unless an ssh of the VM's own is set up), and `gh` is run by a small wrapper.
With no repository on for a VM, nothing of git's or gh's is changed there, and turned off again it's all taken back. Each asks this computer for a token as it runs, over the link
Superego has to the VM; the agents are told in their standing instructions (`~/.agents/AGENTS.md`) whether they may, and to only
when asked.

- **What a token is good for**: one repository you turned on, for an hour at most. Which that is, is worked out here, from
  what this computer knows of the VM and the `origin` of the checkout here it came from; what the VM says only picks among
  those. The switch and the App's being installed are checked each time.
- **When it's over**: a token is revoked as the VM sleeps, is deleted or let go of, as a project's switch goes off (every VM's then, those still
  allowed ask anew), as an account is disconnected (its own alone), and as Superego here stops. One that can't be revoked then is tried again. If
  this computer dies with one out, it ends by itself within the hour.
- **Where it is**: in memory here, and in the git or gh it was made for; gh has it in its environment, and so has what gh runs
  (git and its hooks, an editor, a pager, an extension). A gh alias that's a shell command is refused. Not on a disk, in a log, a template or a transcript.
  But an agent there may ask for one as git does, and could show it: `gh auth token` is refused, asking for it by hand isn't.
- **What it can do that you may not expect**: push to *any* branch GitHub doesn't protect, `main` too, force-pushes and
  deletions included, and merge a pull request. Protect `main` on GitHub to have that refused.
- **A push runs the repository's workflows, which can reach their secrets**, and so can agents there: it can't push a commit
  that changes a workflow file, but it can change the scripts and actions one runs. Turn on only repositories whose workflow secrets you'd
  give an agent, or have GitHub guard them first: environments with required reviewers, and branch rules on what deploys.
- **Whose name**: commits are yours, by name and email; pull requests and comments are the App's bot's (`<App>[bot]`).
- **Whose repositories**: a private App goes only on its own account's, so each account has one, picked by whose the
  project's repository is. Someone else's own account is theirs alone to connect.
- **This computer asleep, offline or restarting**: git and gh there stop, saying so, and never ask for a password: at once
  when the connection is known to be gone, after some 20 seconds when it only seems up.
  Nothing is kept for them there. Archiving is as ever: branches come home, pushed or not.
- **This computer's ssh**: Superego's own connections, git's too, forward nothing of it to a VM (its agent, X11, tickets,
  ports), whatever your ssh config says. Your own `ssh` into one does as your config says: `ForwardAgent no` there (Setup).
- **What a project brings wins**: a credential helper, an ssh of its own (a key, settings for github.com, `core.sshCommand`, `GIT_SSH`, an agent) or `~/.netrc` its setup leaves, a `GH_TOKEN` or `GITHUB_TOKEN` in the
  environment (for gh), a gh that's signed in. With another credential helper for github.com, git gets nothing from here:
  it would hand that helper the token to keep.
- `.agents/setup` runs before the VM is linked to, so it has no access; `.agents/resume` does, the first time too.

**Disconnect…**, for each account, revokes what's out, forgets its key and turns off the repositories that are that
account's; the App itself is yours to delete on GitHub, where it leads you.

## A thread's own VM

- It gets the commit your folder was at as you started it, pushed or not, on a branch of the thread's own; uncommitted
  changes stay here. The steps show in the thread; a failed one says its name and exit code, and Show log has the rest.
- **Given up** (Cancel, Run on this computer), whatever was made for it goes. A create whose answer was lost is asked for again
  under its key, which finds the VM there is; until that's known, the start isn't over.
- **Archived**, what it has comes home first: every branch and tag, commits on no branch, the base and `main` too, into this
  computer's checkout. What isn't committed is asked about (stashes too): commit it (what was staged as a commit of its own, under what's
  in the folder), or let it go. A name taken here by
  other commits is asked about, never moved: a `main` with new commits there comes as `main-2`. Then everything there is
  stopped and it's looked at once more; anything new starts it over. Only then is it deleted. Containers, and what was started
  with sudo or left by `.agents/resume`, are held still for that (frozen as they are), and go on if the archive is called off;
  containers run without root are stopped by name and started again. If something can't be stopped, or it can't be told what
  runs, the archive fails and the VM is kept.
- **Archived while it sleeps**, it isn't woken, where that's certain to lose nothing. As it goes to sleep all it has is
  fetched here already (into `refs/superego/asleep/…` in your checkout, which no branch list shows; `git log --all` does), and
  as it's paused it's looked at once more, Superego there held still. The archive then asks about files from that, makes the
  branches here and deletes the VM. That Cubicle hasn't started it since is told by when it would delete it (`expiresAt`, set
  anew at each pause, to the millisecond, however it was started: from here, over ssh, by a preview), with its memory still
  saved (a snapshot put back under it drops that). It's woken, and all of it done as above, to commit files, and whenever that isn't
  certain: it fell asleep by itself, was started from elsewhere, something of yours still ran there (a terminal, a service, a
  container, a server `.agents/resume` left), there's a stash (none is kept here), a file couldn't be read, Superego here stopped midway, or your Cubicle plan
  never deletes a paused Box, which leaves no sign. What's kept here goes when the VM does. Sleeping takes 2 or 3 seconds
  longer for it, of the 15 to 60 Cubicle takes to pause one.
- **Not guarded against**: someone signing in to the VM, or running a command there from Cubicle's side, in the seconds between
  a last look and the VM stopping (a pause takes Cubicle up to a minute).
  What they write then is lost, whether it's archived asleep or awake.
- **What isn't brought home**: files git ignores (`node_modules`, `config/master.key`), repositories outside the project's, and
  anything beyond the checkout. What can't be
  brought is asked about, never dropped: a repository inside the checkout or a submodule with work of its own (its other
  branches and stashes too), a merge with conflicts, files git was told not to look at, large files git LFS keeps, and,
  with no checkout here to take them, all its branches, whatever a remote was last known to have. Commits only a reflog
  has, or only a remote's branches as fetched there, aren't. Schedules on a VM don't run while it sleeps.

## The Cloud machines page

Every machine with how it stands and what it cost so far (estimated from the time it was awake), Sleep and Wake, its log,
Run setup again; and the templates. **New…** makes one to keep, by a name of your choosing, for any thread; those can also
have their Superego updated, and are deleted there, by the same road as an archive, for every project on them (branches
with no checkout here are asked about).

- **Sleep**: once nothing works there or waits on you, no lane that finished has gone unread for less than 10 minutes, no
  lane's branch has waited less than 2 hours to be landed, and nobody is logged in over ssh. While a thread works, a
  command run through Cubicle's API keeps it awake (`box/keep-awake.sh`): Cubicle doesn't count an agent's work. Its own
  idle timer stays on, for when this computer is off.
- **Deletion by Cubicle**: a machine asleep for 14 days is deleted there. A kept one is started and stopped again two days before
  (that gives it 14 more: checked live), if this computer is on. A thread's is not: its row counts down, and one with
  something to lose, or still starting or being archived, is warned about three days before.
- **A setup that failed** doesn't stop a VM: its thread says so above the message box, with its log, until you dismiss it or
  it's run again. A kept machine's threads do for a day.
- **One machine in trouble** (a record that can't be read, a Box that doesn't answer, one Superego no longer has) is said on its
  row and holds up no other.
- **Left behind**: a VM with this extension's label that nothing here has a record of is stopped and listed, to be deleted; so
  is one Superego itself has lost.
- **Labels**: every VM it makes carries `superego-cloud-machines=<this machine's id>`. It touches no other, nor a snapshot that
  isn't one of its templates. A key for another organization doesn't see them, and that isn't taken for their being gone.
- Machines made before Superego ran them are taken over as it starts, each only if its VM carries its label. Until one is,
  it can't be deleted from here: what's on it couldn't come home first.

## Project bootstrap (`.agents/setup`, `.agents/resume`)

As [Amp's orbs](https://ampcode.com/docs/orbs/customizing) run them, so the same files work in both:

- `.agents/setup` (executable, optional) runs from the repository root when a machine is made for the project, and
  with Run setup again. It may run more than once. It gets the environment's variables, a login shell's PATH with
  `~/.local/bin`, and `SUPEREGO_CLOUD=1` (not `AMP_ORB`). It's stopped after 20 minutes; everything it leaves running
  is stopped when it ends (it runs in a transient systemd unit), except what systemd owns (`sudo systemctl enable --now
  postgresql`). Its output is streamed to the page (Setup log) and kept. A failure leaves the machine usable, marked
  "setup failed", and never saved as a template.
- `.agents/resume` (executable, optional) runs after the machine is made and linked to, and after every wake: waited for 10 seconds,
  then left to carry on. A failure is a warning on the machine, not a stop.
- **Only on machines this extension made.** Both run only through Cubicle's API on a Box carrying this machine's label,
  and refuse to run anywhere without the mark it leaves on each Box it makes (`box/guard.sh`): never on your computer
  or a machine you added yourself.
- `.amp/services.yaml` isn't read yet.

### What every Box has (the base template)

`.agents/setup` scripts are written for Amp's base machine. Each Box starts with: build-essential and pkg-config
(native gems and modules), git, curl, wget, openssh-client, unzip, zip, zstd, xz, jq, ripgrep, lsof (archiving a
lane's worktree needs it), tmux, procps, sqlite3, fzf, vim, ffmpeg, ImageMagick, python3 with pip and venv; the
libraries mise needs to build Ruby (libssl, libyaml, libffi, zlib, readline, gmp); GitHub's own gh; mise; Node (LTS), npm (global
packages go to `~/.local`, on PATH), pnpm, Yarn, Bun and uv through mise; and Superego in `~/.superego-cloud/superego`
(apart from projects, in `~/dev`), not started. Not there: Docker, Chromium, Nix: a project's setup installs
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

- A copied data folder (a restored backup) gives two daemons the same id: each would see the other's VMs as left behind.
- Setup that leaves changed files in the checkout has them asked about as the thread is archived.
- `.amp/services.yaml` isn't read. No agent tools: spending and deleting are yours.

## Tests

Against a stand-in for Cubicle's API (`fake-cubicle.ts`: Boxes are folders here, whose commands run for real, but for
installing packages and Superego; it loses answers, lands creates late and refuses as Cubicle does), one for GitHub
(`fake-github.ts`: the App's making, its installation and tokens, git over HTTPS, as much of the API as `gh` uses) and either a
stand-in for Superego's half (`test-world.ts`) or the real one (`core.test.ts`, a daemon at each end):

```sh
cd extensions/cloud-machines
superego extension test "$PWD" --timeout 200
```

Against an API newer than the installed Superego, with its checkout: from the checkout's folder, `SUPEREGO_HOME=/tmp/x node
app/bin/superego.ts extension test <this folder>`.

`github-vm.test.ts` runs a real git and, where there is one, a real gh against it; with `CM_SUPEREGO=<a checkout>` (and `CM_NODE`,
its node), the VM's side asks with that checkout's own `superego ask-home`.

The VM's scripts are Debian's (setsid, `tail --pid`, GNU timeout, bash 4, systemd): their own tests (`scripts.test.ts`) run
on Linux and are skipped elsewhere, where the stand-in Boxes run portable ones (`fake-runners.ts`); `CM_AS_MAC=1` tries
that on Linux. `CM_LOOK=<dir>` has `ui.test.tsx` write its pages as HTML.

Against the real API (a few cents; what they made is deleted at the end, and what couldn't be is named):

```sh
CUBICLE_LIVE_KEY=cbk_… superego extension test "$PWD/cubicle.live.test.ts" --timeout 1200
# A thread's whole life on a VM, some 8 minutes:
CUBICLE_LIVE_KEY=cbk_… CM_SUPEREGO=~/dev/superego CM_ENVIRONMENT=<one with a model key> \
  superego extension test "$PWD/whole.live.test.ts" --timeout 2500
```
