// The Box-side scripts, run for real in bash here, each in a temporary home standing in for a Box's: the setup runner
// (refused anywhere unclaimed, a project's setup run with the environment and leftovers stopped, the time limit), the
// resume runner (waited for 10s at most, then left running), keep-awake (ends once nothing works) and work.sh.
import { execFile, spawn } from 'node:child_process'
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
  // Nobody logged in on the stand-in Box (this computer's own logins aren't its).
  await mkdir(join(home, '.local', 'bin'), { recursive: true })
  await writeFile(join(home, '.local', 'bin', 'who'), '#!/usr/bin/env bash\n', { mode: 0o755 })
  const r = await run(scriptArgv('work.sh', 'dev/app'))
  expect(JSON.parse(r.out.trim())).toEqual({ branches: ['lane'], dirty: [join(home, 'wt')], sessions: 0 })
})

  it('B3: makes Superego’s service with no login session (XDG_RUNTIME_DIR), its command wrapped in cubicle-env so it gets the environment', async () => {
  const bin = join(home, '.local', 'bin')
  const units = join(home, '.config', 'systemd', 'user')
  await mkdir(bin, { recursive: true })
  await mkdir(units, { recursive: true })
  await writeFile(join(bin, 'superego'), `#!/usr/bin/env bash\necho "superego $* XDG=$XDG_RUNTIME_DIR"\nprintf '[Service]\\nExecStart=/home/cubicle/.local/bin/superego daemon run\\n' > "${units}/superego.service"\n`, { mode: 0o755 })
  await writeFile(join(bin, 'systemctl'), '#!/usr/bin/env bash\necho "systemctl $* XDG=$XDG_RUNTIME_DIR"\n', { mode: 0o755 })
  await writeFile(join(bin, 'cubicle-env'), '#!/usr/bin/env bash\nshift; exec "$@"\n', { mode: 0o755 })
  const r = await run(scriptArgv('activate.sh'), { CLOUD_MACHINES_NO_SYSTEMD: '' })
  const uid = process.getuid?.()
  expect(r.code).toBe(0)
  expect(r.out).toContain(`superego daemon install XDG=/run/user/${uid}`)
  expect(r.out).toContain(`systemctl --user daemon-reload XDG=/run/user/${uid}`)
  expect(r.out).toContain('systemctl --user restart superego.service')
  expect(await readFile(join(units, 'superego.service.d', 'cubicle-env.conf'), 'utf8'))
    .toBe(`[Service]\nExecStart=\nExecStart=${join(bin, 'cubicle-env')} -- /home/cubicle/.local/bin/superego daemon run\n`)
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

  it('work.sh: a checkout pushed from a feature branch has that as its base, and someone logged in is counted', async () => {
  const repo = join(home, 'dev', 'app')
  await mkdir(repo, { recursive: true })
  const git = (...args: string[]) => sh('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
  await git('init', '-q', '-b', 'feat-x')
  await git('commit', '-q', '--allow-empty', '-m', 'one')
  await mkdir(join(home, '.local', 'bin'), { recursive: true })
  await writeFile(join(home, '.local', 'bin', 'who'), '#!/usr/bin/env bash\necho "me pts/0"\n', { mode: 0o755 })
  const r = await run(scriptArgv('work.sh', 'dev/app', 'feat-x'))
  expect(JSON.parse(r.out.trim())).toEqual({ branches: [], dirty: [], sessions: 1 })
})
})
