// The Box-side scripts, run for real in bash here, each in a temporary home standing in for a Box's: the setup runner
// (refused anywhere unclaimed, a project's setup run with the environment and leftovers stopped, the time limit), the
// resume runner (waited for 10s at most, then left running), keep-awake (ends once nothing works) and work.sh.
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boxScriptsRun } from './fake-runners.ts'
import { scriptArgv } from './local.ts'

const sh = promisify(execFile)
let home: string
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'cm-box-')) })
afterEach(async () => { await rm(home, { recursive: true, force: true }) })

/** A script as the provider runs it, in `home`: its output and exit code. */
function run(argv: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; out: string; ms: number }>((resolve) => {
    const started = Date.now()
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd: home, env: { HOME: home, PATH: '/usr/local/bin:/usr/bin:/bin', CLOUD_MACHINES_NO_SYSTEMD: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out, ms: Date.now() - started }))
  })
}

async function project(setup?: string, resume?: string) {
  const repo = join(home, 'dev', 'app')
  await mkdir(join(repo, '.agents'), { recursive: true })
  if (setup !== undefined) { await writeFile(join(repo, '.agents', 'setup'), setup); await chmod(join(repo, '.agents', 'setup'), 0o755) }
  if (resume !== undefined) { await writeFile(join(repo, '.agents', 'resume'), resume); await chmod(join(repo, '.agents', 'resume'), 0o755) }
  return repo
}
const claim = async (id = 'box-1') => { await run(scriptArgv('claim.sh', id)) }
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }


// They're Debian's: setsid, `tail --pid`, GNU timeout, bash 4's mapfile, systemd. Elsewhere (a Mac) they're skipped,
// and the engine's tests run on portable stand-ins of them (fake-runners.ts).
describe.skipIf(!boxScriptsRun)('the Box’s scripts, in bash (Debian only: they need setsid, tail --pid, GNU timeout, bash 4, systemd)', () => {
  it('refuses to run setup anywhere cloud-machines didn’t claim: no mark, another Box’s mark, or no guard at all', async () => {
  await project('#!/usr/bin/env bash\ntouch "$HOME/ran"\n')
  const unclaimed = await run(scriptArgv('setup.sh', 'dev/app', '60'), { SUPEREGO_CLOUD_BOX: 'box-1' })
  expect(unclaimed.code).toBe(97)
  expect(unclaimed.out).toContain("refused: this isn't a machine cloud-machines made")
  await claim('box-2')
  const other = await run(scriptArgv('setup.sh', 'dev/app', '60'), { SUPEREGO_CLOUD_BOX: 'box-1' })
  expect(other.code).toBe(97)
  const unnamed = await run(scriptArgv('setup.sh', 'dev/app', '60'))
  expect(unnamed.code).toBe(97)
  // Run as a file, without guard.sh before it: refused, never run unguarded.
  const bare = await run(['bash', new URL('./box/setup.sh', import.meta.url).pathname, 'dev/app', '60'], { SUPEREGO_CLOUD_BOX: 'box-2' })
  expect(bare.code).toBe(97)
  const resume = await run(scriptArgv('resume.sh', 'dev/app', '1'), { SUPEREGO_CLOUD_BOX: 'box-1' })
  expect(resume.code).toBe(97)
  await expect(readFile(join(home, 'ran'))).rejects.toThrow()
})

  it('runs setup from the repository root with the environment, PATH with ~/.local/bin and SUPEREGO_CLOUD=1, not AMP_ORB, and stops what it leaves', async () => {
  const repo = await project(`#!/usr/bin/env bash
set -euo pipefail
echo "in $(pwd)"
echo "cloud=$SUPEREGO_CLOUD orb=\${AMP_ORB:-unset} secret=$PROJECT_SECRET"
case ":$PATH:" in *":$HOME/.local/bin:"*) echo "path ok" ;; esac
sleep 300 &
echo $! > "$HOME/left.pid"
setsid sleep 301 < /dev/null > /dev/null 2>&1 &
echo "done"
`)
  await claim()
  const r = await run(scriptArgv('setup.sh', 'dev/app', '60'), { SUPEREGO_CLOUD_BOX: 'box-1', PROJECT_SECRET: 'from-the-environment' })
  expect(r.code).toBe(0)
  expect(r.out).toContain(`in ${repo}`)
  expect(r.out).toContain('cloud=1 orb=unset secret=from-the-environment')
  expect(r.out).toContain('path ok')
  expect(r.out).toContain('in a session of its own')
  expect(r.out).toMatch(/cloud-machines: setup exited 0 after \d+s/)
  expect(await readFile(join(home, '.superego-cloud', 'logs', 'setup.log'), 'utf8')).toContain('done')
  const left = Number(await readFile(join(home, 'left.pid'), 'utf8'))
  await new Promise((r) => setTimeout(r, 200))
  expect(alive(left)).toBe(false)
})

  it('says why a setup failed, and stops one at its limit', async () => {
  await project('#!/usr/bin/env bash\necho "Add RAILS_MASTER_KEY" >&2\nexit 1\n')
  await claim()
  const failed = await run(scriptArgv('setup.sh', 'dev/app', '60'), { SUPEREGO_CLOUD_BOX: 'box-1' })
  expect(failed.code).toBe(1)
  expect(failed.out).toContain('Add RAILS_MASTER_KEY')
  expect(failed.out).toContain('setup exited 1')

  await writeFile(join(home, 'dev', 'app', '.agents', 'setup'), '#!/usr/bin/env bash\necho start\nsleep 30\n')
  const slow = await run(scriptArgv('setup.sh', 'dev/app', '2'), { SUPEREGO_CLOUD_BOX: 'box-1' })
  expect(slow.code).not.toBe(0)
  expect(slow.ms).toBeLessThan(15_000)
  expect(slow.out).toContain('setup stopped after 0 minutes')
}, 30_000)

  it('says so when there is no .agents/setup, or it isn’t executable', async () => {
  await project()
  await claim()
  const none = await run(scriptArgv('setup.sh', 'dev/app', '60'), { SUPEREGO_CLOUD_BOX: 'box-1' })
  expect(none).toMatchObject({ code: 0 })
  expect(none.out).toContain('no .agents/setup')
  await writeFile(join(home, 'dev', 'app', '.agents', 'setup'), 'echo hi\n')
  const plain = await run(scriptArgv('setup.sh', 'dev/app', '60'), { SUPEREGO_CLOUD_BOX: 'box-1' })
  expect(plain.code).toBe(96)
})

  it('runs setup in a transient systemd unit where the user has systemd, and stops what it leaves there too', async () => {
  const systemd = await sh('systemctl', ['--user', 'show-environment']).then(() => true, () => false)
  if (!systemd) return
  await project('#!/usr/bin/env bash\nsetsid sleep 302 < /dev/null > /dev/null 2>&1 &\necho $! > "$HOME/left.pid"\necho "unit ok $SUPEREGO_CLOUD"\n')
  await claim()
  const r = await run(scriptArgv('setup.sh', 'dev/app', '60'), {
    SUPEREGO_CLOUD_BOX: 'box-1', CLOUD_MACHINES_NO_SYSTEMD: '',
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.()}`,
    ...(process.env.DBUS_SESSION_BUS_ADDRESS ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS } : {}),
  })
  expect(r.out).toContain('in a transient systemd unit')
  expect(r.out).toContain('unit ok 1')
  expect(r.code).toBe(0)
  const left = Number(await readFile(join(home, 'left.pid'), 'utf8'))
  await new Promise((r) => setTimeout(r, 500))
  expect(alive(left)).toBe(false)
}, 30_000)

  it('waits for .agents/resume up to its limit, then lets it carry on; says how it ended', async () => {
  await project(undefined, '#!/usr/bin/env bash\necho resumed\nexit 3\n')
  await claim()
  const quick = await run(scriptArgv('resume.sh', 'dev/app', '5'), { SUPEREGO_CLOUD_BOX: 'box-1' })
  expect(quick.out.split('\n')[0]).toBe('exit 3')
  expect(quick.out).toContain('resumed')

  await writeFile(join(home, 'dev', 'app', '.agents', 'resume'), '#!/usr/bin/env bash\necho slow\nsleep 3\necho later\n')
  const slow = await run(scriptArgv('resume.sh', 'dev/app', '1'), { SUPEREGO_CLOUD_BOX: 'box-1' })
  expect(slow.out.split('\n')[0]).toBe('running')
  expect(slow.ms).toBeLessThan(2_500)
  await new Promise((r) => setTimeout(r, 3_500))
  const check = await run(scriptArgv('resume.sh', 'dev/app', 'check'), { SUPEREGO_CLOUD_BOX: 'box-1' })
  expect(check.out.split('\n')[0]).toBe('exit 0')
  expect(check.out).toContain('later')
}, 15_000)

  it('keeps awake while a thread works, and ends once none has for a while', async () => {
  await mkdir(join(home, '.local', 'bin'), { recursive: true })
  await writeFile(join(home, '.local', 'bin', 'superego'), '#!/usr/bin/env bash\n[[ $* == *--snoozed* ]] && { echo "[]"; exit 0; }\ncat "$HOME/threads.json"\n', { mode: 0o755 })
  await writeFile(join(home, 'threads.json'), JSON.stringify([{ id: '1', title: 'x "working"', status: { state: 'working' } }]))
  const child = run(scriptArgv('keep-awake.sh', '2', '1'))
  await new Promise((r) => setTimeout(r, 2_500))
  await writeFile(join(home, 'threads.json'), JSON.stringify([{ id: '1', title: 'state: working', status: { state: 'idle' } }]))
  const r = await child
  expect(r.code).toBe(0)
  expect(r.out).toContain('working: 1')
  expect(r.out).toContain('nothing working for 2s')
  expect(r.ms).toBeGreaterThan(4_000)
}, 20_000)

  it('names the branches whose work isn’t landed and the worktrees with uncommitted changes', async () => {
  const repo = join(home, 'dev', 'app')
  await mkdir(repo, { recursive: true })
  const git = (...args: string[]) => sh('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
  await git('init', '-q', '-b', 'main')
  await writeFile(join(repo, 'a'), '1')
  await git('add', '.')
  await git('commit', '-qm', 'one')
  await git('branch', 'landed')
  await git('worktree', 'add', '-q', '-b', 'lane', join(home, 'wt'))
  await writeFile(join(home, 'wt', 'b'), '2')
  await sh('git', ['-C', join(home, 'wt'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'x', '--allow-empty'])
  await writeFile(join(home, 'wt', 'c'), 'dirty')
  // Nobody logged in on the stand-in Box but its console, which Cubicle keeps signed in.
  await mkdir(join(home, '.local', 'bin'), { recursive: true })
  await writeFile(join(home, '.local', 'bin', 'who'), '#!/usr/bin/env bash\necho "cubicle  tty1         2026-12-22 16:36"\n', { mode: 0o755 })
  const r = await run(scriptArgv('work.sh', 'dev/app'))
  expect(JSON.parse(r.out.trim())).toEqual({ branches: ['lane'], dirty: [join(home, 'wt')], sessions: 0 })
})

  it('B3: makes Superego’s service with no login session (XDG_RUNTIME_DIR)', async () => {
  const bin = join(home, '.local', 'bin')
  const units = join(home, '.config', 'systemd', 'user')
  await mkdir(bin, { recursive: true })
  await mkdir(units, { recursive: true })
  await writeFile(join(bin, 'superego'), `#!/usr/bin/env bash\necho "superego $* XDG=$XDG_RUNTIME_DIR"\nprintf '[Service]\\nExecStart=/home/cubicle/.local/bin/superego daemon run\\n' > "${units}/superego.service"\n`, { mode: 0o755 })
  const r = await run(scriptArgv('activate.sh'), { CLOUD_MACHINES_NO_SYSTEMD: '' })
  const uid = process.getuid?.()
  expect(r.code).toBe(0)
  expect(r.out).toContain(`superego daemon install XDG=/run/user/${uid}`)
})

  it('B3: the runners find systemd’s user manager with no login session', async () => {
  await project('#!/usr/bin/env bash\necho "runtime=$XDG_RUNTIME_DIR"\n')
  await claim()
  const r = await run(scriptArgv('setup.sh', 'dev/app', '60'), { SUPEREGO_CLOUD_BOX: 'box-1' })
  expect(r.out).toContain(`runtime=/run/user/${process.getuid?.()}`)
})

  it('13: keep-awake gives a Superego that doesn’t answer up as nothing working', async () => {
  await mkdir(join(home, '.local', 'bin'), { recursive: true })
  await writeFile(join(home, '.local', 'bin', 'superego'), '#!/usr/bin/env bash\nsleep 60\n', { mode: 0o755 })
  const r = await run(scriptArgv('keep-awake.sh', '1', '1', '1'))
  expect(r.code).toBe(0)
  expect(r.out).toContain('nothing working for 1s')
  expect(r.ms).toBeLessThan(15_000)
}, 20_000)

  /** A machine to install the basics on: apt as `apt` has it (its Nth call in $n), and nothing else really installed. */
  async function fresh(apt: string) {
    const bin = join(home, '.local', 'bin')
    await mkdir(bin, { recursive: true })
    const stub = (name: string, text: string) => writeFile(join(bin, name), `#!/usr/bin/env bash\n${text}\n`, { mode: 0o755 })
    await stub('sudo', 'case $1 in tee) cat > /dev/null ;; loginctl) ;; *) exec "$@" ;; esac')
    await stub('apt-get', `for a in "$@"; do case $a in update | install) what=$a; break ;; esac; done\necho "$what" >> "$HOME/apt.calls"\nn=$(grep -c "^$what$" "$HOME/apt.calls")\n${apt}`)
    await stub('cloud-init', 'echo "$*" >> "$HOME/cloud-init.calls"; exit 2')
    await stub('dpkg-query', 'exit 1')
    for (const name of ['mise', 'npm', 'yarn', 'sleep']) await stub(name, 'exit 0')
    return run(scriptArgv('install-base.sh'), { PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`, CLOUD_MACHINES_APT_WAIT: '2' })
  }
  const LOCKED = 'echo "E: Could not get lock /var/lib/apt/lists/lock. It is held by process 531 (apt-get)"; echo "E: Unable to lock directory /var/lib/apt/lists/"; exit 100'
  const calls = async (file: string) => (await readFile(join(home, file), 'utf8')).trim().split('\n')

  it('installs the basics once a fresh machine’s own apt is done: its first boot waited for, a lock it holds tried again', async () => {
    const r = await fresh(`[[ $what == update && $n -le 3 ]] && { ${LOCKED}; }\n[[ $what == install && $n == 1 ]] && { echo "E: Could not get lock /var/cache/apt/archives/lock"; exit 100; }\nexit 0`)
    expect(r.out).toContain('==> Base ready')
    expect(r.code).toBe(0)
    expect(await calls('cloud-init.calls')).toEqual(['status --wait'])
    expect(await calls('apt.calls')).toEqual(['update', 'update', 'update', 'update', 'install', 'install'])
  }, 20_000)

  it('gives up on a lock that’s never let go, saying whose; and on what isn’t a lock after three tries', async () => {
    const held = await fresh(LOCKED)
    expect(held.code).not.toBe(0)
    expect(held.out).toContain('held by process 531')
    expect(held.out).toContain('==> Gave up: another apt held its lock for 2 seconds')
    expect(held.out).not.toContain('Base ready')
    await rm(join(home, 'apt.calls'))
    const broken = await fresh('[[ $what == install ]] && { echo "E: Unable to locate package nope"; exit 100; }\nexit 0')
    expect(broken.code).not.toBe(0)
    expect(await calls('apt.calls')).toEqual(['update', 'install', 'install', 'install'])
  }, 30_000)

  /** systemd as a script sees it: its units and what runs, a line each in ~/units; sudo, loginctl, and nobody killed. */
  async function systemd(units: string, more = '') {
    const bin = join(home, '.local', 'bin')
    await mkdir(bin, { recursive: true })
    await mkdir(join(home, '.superego-cloud'), { recursive: true })
    await writeFile(join(home, 'units.txt'), units)
    await writeFile(join(bin, 'sudo'), '#!/usr/bin/env bash\nexec "$@"\n', { mode: 0o755 })
    await writeFile(join(bin, 'loginctl'), '#!/usr/bin/env bash\necho yes\n', { mode: 0o755 })
    await writeFile(join(bin, 'python3'), '#!/usr/bin/env bash\necho quiet\n', { mode: 0o755 })
    await writeFile(join(bin, 'superego'), '#!/usr/bin/env bash\necho []\n', { mode: 0o755 })
    await writeFile(join(bin, 'systemctl'), `#!/usr/bin/env bash
echo "$*" >> "$HOME/asked"
${more}
[[ $1 == --user ]] && exit 0
case $1 in
  list-units) sed 's/$/ loaded active running x/' "$HOME/units.txt" ;;
  stop) sed -i "/^$2\$/d" "$HOME/units.txt" ;;
  start) echo "$2" >> "$HOME/units.txt" ;;
  is-active) for u in "$@"; do grep -qxF -- "$u" "$HOME/units.txt" && exit 0; done; exit 3 ;;
esac
exit 0
`, { mode: 0o755 })
    await writeFile(join(home, 'cgroup'), '0::/system.slice/cubicle-guest-daemon.service')
    await claim()
  }
  const quiet = () => run(scriptArgv('quiet.sh'), { SUPEREGO_CLOUD_BOX: 'box-1', CLOUD_MACHINES_NO_SYSTEMD: '', CLOUD_MACHINES_CGROUP: join(home, 'cgroup') })
  const uid = process.getuid?.()

  it('15: the last look stops a setup’s services though no list of what ran before them was kept, and says when it can’t', async () => {
    const units = `cubicle-guest-daemon.service\nssh.service\ndbus.service\nsystemd-journald.service\nuser@${uid}.service\npostgresql@15-main.service\ncron.service\ndocker.socket\n`
    await systemd(units)
    await rm(join(home, '.superego-cloud', 'units'), { force: true })
    const r = await quiet()
    expect(r.out).toContain('quiet')
    expect(r.code).toBe(0)
    expect((await readFile(join(home, 'units.txt'), 'utf8')).trim().split('\n')).toEqual(['cubicle-guest-daemon.service', 'ssh.service', 'dbus.service', 'systemd-journald.service'])
    expect((await readFile(join(home, '.superego-cloud', 'stopped'), 'utf8')).trim().split('\n')).toEqual(['postgresql@15-main.service', 'cron.service', 'docker.socket'])
    // What runs can't be listed; one that doesn't stop; the user's manager that doesn't.
    for (const [more, says] of [
      ['[[ $1 == list-units ]] && exit 1', "couldn't list"],
      ['[[ $1 == stop && $2 == postgresql* ]] && exit 0', 'postgresql@15-main.service'],
      [`[[ $1 == stop && $2 == user@* ]] && exit 0`, `user@${uid}.service`],
    ] as const) {
      await systemd(units, more)
      const failed = await quiet()
      expect(failed.code, says).toBe(1)
      expect(failed.out).toContain(says)
    }
  }, 30_000)

  /**
   * The last look as it's paused (still.py), on a machine as /proc and systemd would have it: Superego a real process, to be
   * held; whatever else is said to run there. `line`: the hash it's to find.
   */
  async function lastLook({ units = '', userUnits = '', others = [], seconds = '30', line }: { units?: string; userUnits?: string; others?: { pid?: number; name: string; cgroup: string; argv?: string[]; tty?: number; parent?: number }[]; seconds?: string; line?: string } = {}) {
    const bin = join(home, '.local', 'bin')
    await mkdir(bin, { recursive: true })
    await mkdir(join(home, '.superego-cloud'), { recursive: true })
    await writeFile(join(home, '.superego-cloud', 'units'), 'docker.service\ncontainerd.service\napt-daily.timer\ndocker.socket\n')
    const superego = spawn('sleep', ['300'])
    cleanups.push(() => superego.kill('SIGKILL'))
    await writeFile(join(bin, 'systemctl'), `#!/usr/bin/env bash
[[ $* == *superego.service* ]] && { echo ${superego.pid}; exit 0; }
[[ $* == *cubicle-guest-daemon.service* ]] && { echo 163; exit 0; }
[[ $1 == --user ]] && { printf '${userUnits}'; exit 0; }
[[ $* == *--type=service* ]] && { printf 'ssh.service loaded\\ncubicle-guest-daemon.service loaded\\ndocker.service loaded\\n${units}'; exit 0; }
[[ $* == *--type=socket* ]] && printf 'apt-daily.timer loaded\\ndocker.socket loaded\\ndbus.socket loaded\\n'
exit 0
`, { mode: 0o755 })
    const proc = join(home, 'proc')
    await rm(proc, { recursive: true, force: true })
    const uid = process.getuid!()
    const user = `/user.slice/user-${uid}.slice/user@${uid}.service`
    const base: typeof others = [
      { pid: 1, name: 'systemd', cgroup: '/init.scope', parent: 0 }, { pid: 163, name: 'cubicle-guest-d', cgroup: '/system.slice/cubicle-guest-daemon.service' },
      { pid: 190, name: 'dockerd', cgroup: '/system.slice/docker.service' }, { pid: 399, name: 'systemd', cgroup: `${user}/init.scope` },
      { pid: 173, name: 'login', cgroup: '/user.slice/user-1000.slice/session-1.scope', tty: 1025 }, { pid: 405, name: 'bash', cgroup: '/user.slice/user-1000.slice/session-1.scope', tty: 1025, argv: ['-bash'], parent: 173 },
      { pid: 135, name: '(udev-worker)', cgroup: '/system.slice/systemd-udevd.service/udev' }, { pid: 44, name: 'kworker/0:1', cgroup: '/', parent: 2 },
      { pid: superego.pid!, name: 'node', cgroup: `${user}/app.slice/superego.service` },
      { pid: 700, name: 'bash', cgroup: '/system.slice/cubicle-guest-daemon.service', argv: ['bash', '-c', 'x', 'keep-awake.sh', '90'], parent: 163 }, { pid: 701, name: 'sleep', cgroup: '/system.slice/cubicle-guest-daemon.service', argv: ['sleep', '15'], parent: 700 },
    ]
    for (const [n, p] of [...base, ...others].entries()) {
      const dir = join(proc, String(p.pid ?? 900 + n))
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'stat'), `${p.pid ?? 900 + n} (${p.name}) S ${p.parent ?? 1} 1 1 ${p.tty ?? 0} -1 0`)
      await writeFile(join(dir, 'cgroup'), `0::${p.cgroup.replace('USER', user)}\n`)
      await writeFile(join(dir, 'cmdline'), `${(p.argv ?? [p.name]).join('\0')}\0`)
    }
    const path = { PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`, CLOUD_MACHINES_PROC: proc }
    const there = await run(scriptArgv('inventory.py', 'dev/app'), path)
    const r = await run(scriptArgv('still.py', line ?? createHash('sha256').update(there.out.trim()).digest('hex'), seconds, 'dev/app'), path)
    const held = async () => (await readFile(`/proc/${superego.pid}/stat`, 'utf8')).split(') ')[1]![0] === 'T'
    return { said: r.out.trim(), held, letGo: () => run(scriptArgv('still.py', 'let-go'), path), user }
  }
  const cleanups: (() => unknown)[] = []
  afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })
  const checkout = async () => {
    const repo = join(home, 'dev', 'app')
    await mkdir(repo, { recursive: true })
    await sh('git', ['-C', repo, 'init', '-q', '-b', 'main'])
    await sh('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one'])
    return repo
  }

  it('holds Superego still as a machine is paused, once all is as it was and nothing of the user’s runs; and lets it go', async () => {
    await checkout()
    const quiet = await lastLook()
    expect(quiet.said).toBe('same')
    expect(await quiet.held()).toBe(true)
    await quiet.letGo()
    expect(await quiet.held()).toBe(false)
    // The machine's own updates, by a timer it came with, are nobody's work.
    const updating = await lastLook({ units: 'apt-daily.service loaded\\n', others: [{ name: 'apt', cgroup: '/system.slice/apt-daily.service' }] })
    expect(updating.said).toBe('same')
    // By itself in time, should nobody pause it.
    const forgotten = await lastLook({ seconds: '2' })
    expect(await forgotten.held()).toBe(true)
    await new Promise((r) => setTimeout(r, 3_000))
    expect(await forgotten.held()).toBe(false)
  }, 30_000)

  it('says what runs there that could still write, or is due to, or that something changed, and lets Superego go at once', async () => {
    const repo = await checkout()
    const cases: [says: string, more: Parameters<typeof lastLook>[0]][] = [
      ['busy: bash', { others: [{ name: 'bash', cgroup: 'USER/app.slice/superego.service', tty: 34816 }] }],
      ['busy: vite', { others: [{ name: 'vite', cgroup: '/system.slice/cubicle-guest-daemon.service' }] }],
      ['busy: redis-server', { others: [{ name: 'redis-server', cgroup: '/system.slice/docker-0f3a.scope' }] }],
      ['busy: postgres', { others: [{ name: 'postgres', cgroup: 'USER/app.slice/pg.service' }] }],
      ['busy: bash, vim', { others: [{ name: 'vim', cgroup: '/user.slice/user-1000.slice/session-1.scope', tty: 1025, argv: ['vim'], parent: 405 }] }],
      ['busy: sshd', { others: [{ name: 'sshd', cgroup: '/user.slice/user-1000.slice/session-7.scope' }] }],
      ['busy: postgresql@15-main.service', { units: 'postgresql@15-main.service loaded\\n' }],
      ['busy: cron.service', { units: 'cron.service loaded\\n' }],
      ['busy: backup.timer', { userUnits: 'backup.timer loaded\\nsystemd-tmpfiles-clean.timer loaded\\n' }],
      ['other', { line: 'x' }],
    ]
    for (const [says, more] of cases) {
      const r = await lastLook(more)
      expect(r.said.split(', ').includes(says) || r.said.startsWith(says), `${says}: ${r.said}`).toBe(true)
      expect(await r.held(), says).toBe(false)
    }
    // One made before what's the machine's own was written down: nothing's known to be.
    await rm(join(repo, '.git', 'HEAD'))
    const broken = await lastLook()
    expect(broken.said).toMatch(/^unknown: |^other/)
    expect(await broken.held()).toBe(false)
  }, 90_000)

  it('15: what doesn’t start again is said, and tried again the next time, Superego back all the same', async () => {
    await systemd('', '[[ $1 == start && $2 == postgresql* && -e $HOME/broken ]] && exit 1')
    await writeFile(join(home, 'broken'), '')
    await writeFile(join(home, '.superego-cloud', 'stopped'), 'postgresql@15-main.service\ncron.service\n')
    const revive = () => run(scriptArgv('revive.sh'), { SUPEREGO_CLOUD_BOX: 'box-1' })
    const r = await revive()
    expect(r.code).toBe(0)
    expect(r.out.trim().split('\n').at(-1)).toBe('not started: postgresql@15-main.service')
    expect(await readFile(join(home, '.superego-cloud', 'stopped'), 'utf8')).toBe('postgresql@15-main.service\n')
    await rm(join(home, 'broken'))
    expect((await revive()).out.trim().split('\n').at(-1)).toBe('revived')
    await expect(readFile(join(home, '.superego-cloud', 'stopped'))).rejects.toThrow()
  }, 30_000)

  it('work.sh: a checkout pushed from a feature branch has that as its base, and someone logged in is counted', async () => {
  const repo = join(home, 'dev', 'app')
  await mkdir(repo, { recursive: true })
  const git = (...args: string[]) => sh('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
  await git('init', '-q', '-b', 'feat-x')
  await git('commit', '-q', '--allow-empty', '-m', 'one')
  await mkdir(join(home, '.local', 'bin'), { recursive: true })
  await writeFile(join(home, '.local', 'bin', 'who'), '#!/usr/bin/env bash\necho "me tty1"; echo "me pts/0"\n', { mode: 0o755 })
  const r = await run(scriptArgv('work.sh', 'dev/app', 'feat-x'))
  expect(JSON.parse(r.out.trim())).toEqual({ branches: [], dirty: [], sessions: 1 })
})
})
