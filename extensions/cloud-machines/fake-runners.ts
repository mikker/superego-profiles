// Portable stand-ins for the Box's runners (box/setup.sh, resume.sh, keep-awake.sh, work.sh), for the stand-in Cubicle
// where those can't run as they are: they're written for Debian (setsid, `tail --pid`, systemd, bash 4's mapfile,
// GNU timeout), and a Mac has none of that. Same protocol as the scripts: the same arguments and guard, the same
// exit codes (97 refused, 98 no checkout, 96 not executable), the same first lines and logs in ~/.superego-cloud/logs.
// On Linux the real scripts run under the engine's tests; these run there only when asked (CM_AS_MAC=1), to try what
// a Mac runs. The scripts themselves are tested in scripts.test.ts, on Linux.
import { spawn, spawnSync } from 'node:child_process'
import { access, appendFile, constants, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Script } from './fake-cubicle.ts'

/** Whether the real Box scripts can run here: Linux with util-linux's setsid (not when trying what a Mac does). */
export const boxScriptsRun = process.platform === 'linux' && process.env.CM_AS_MAC !== '1'
  && spawnSync('sh', ['-c', 'command -v setsid']).status === 0

const pathOf = (home: string) => `${home}/.local/bin:/usr/local/bin:/usr/bin:/bin`

/** The guard (guard.sh): the Box's mark must name the Box the command says it runs on. */
async function guarded(home: string, env: Record<string, string>, say: (text: string) => void) {
  const mark = await readFile(join(home, '.superego-cloud', 'box'), 'utf8').catch(() => undefined)
  if (!env.SUPEREGO_CLOUD_BOX || mark?.trim() !== env.SUPEREGO_CLOUD_BOX) {
    say("cloud-machines: refused: this isn't a machine cloud-machines made\n")
    return false
  }
  return true
}

const executable = (path: string) => access(path, constants.X_OK).then(() => true, () => false)
const exists = (path: string) => access(path).then(() => true, () => false)

/** Run `file` in `cwd` in a process group of its own; what's left of the group is stopped once it ends. */
function runGroup(file: string, cwd: string, env: Record<string, string>, out: (text: string) => void, limitMs: number, signal: AbortSignal) {
  return new Promise<{ code: number; timedOut: boolean }>((resolve) => {
    const child = spawn(file, [], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    const kill = () => { try { process.kill(-child.pid!, 'SIGKILL') } catch { /* gone */ } }
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; kill() }, limitMs)
    signal.addEventListener('abort', kill, { once: true })
    child.stdout.on('data', (d: Buffer) => out(d.toString()))
    child.stderr.on('data', (d: Buffer) => out(d.toString()))
    child.on('exit', (code) => { clearTimeout(timer); kill(); resolve({ code: code ?? 1, timedOut }) })
  })
}

const setup: Script = async (box, [dir = '', limit = '1200'], say, { env, signal }) => {
  if (!await guarded(box.home, env, say)) return 97
  const repo = join(box.home, dir)
  if (!await exists(repo)) { say(`cloud-machines: no checkout at ${repo}\n`); return 98 }
  const file = join(repo, '.agents', 'setup')
  if (!await exists(file)) { say('cloud-machines: no .agents/setup\n'); return 0 }
  if (!await executable(file)) { say("cloud-machines: .agents/setup isn't executable: chmod +x it and commit that\n"); return 96 }
  const logs = join(box.home, '.superego-cloud', 'logs')
  await mkdir(logs, { recursive: true })
  const log = join(logs, 'setup.log')
  await writeFile(log, '')
  const both = (text: string) => { say(text); void appendFile(log, text).catch(() => { /* Its Box is gone. */ }) }
  both('cloud-machines: running .agents/setup in a session of its own (stand-in)\n')
  const started = Date.now()
  const { code, timedOut } = await runGroup(file, repo, { ...env, SUPEREGO_CLOUD: '1', PATH: pathOf(box.home) }, both, Number(limit) * 1000, signal)
  const took = Math.round((Date.now() - started) / 1000)
  if (timedOut) both(`cloud-machines: setup stopped after ${Math.round(Number(limit) / 60)} minutes\n`)
  both(`cloud-machines: setup exited ${timedOut ? 124 : code} after ${took}s\n`)
  return timedOut ? 124 : code
}

const resume: Script = async (box, [dir = '', wait = '10'], say, { env }) => {
  if (!await guarded(box.home, env, say)) return 97
  const logs = join(box.home, '.superego-cloud', 'logs')
  await mkdir(logs, { recursive: true })
  const log = join(logs, 'resume.log')
  const status = join(logs, 'resume.status')
  const tell = async () => {
    const said = await readFile(status, 'utf8').catch(() => undefined)
    say(said === undefined ? 'none\n' : said.trim() ? `exit ${said.trim()}\n` : 'running\n')
    say((await readFile(log, 'utf8').catch(() => '')).slice(-4000))
  }
  if (wait === 'check') { await tell(); return 0 }
  const repo = join(box.home, dir)
  if (!await exists(repo)) { say(`cloud-machines: no checkout at ${repo}\n`); return 98 }
  const file = join(repo, '.agents', 'resume')
  if (!await executable(file)) { say('none\n'); return 0 }
  await writeFile(status, '')
  await writeFile(log, '')
  // Left to carry on past the wait, as the script's setsid does: nothing stops it.
  const child = spawn(file, [], { cwd: repo, env: { ...env, SUPEREGO_CLOUD: '1', PATH: pathOf(box.home) }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  child.stdout.on('data', (d: Buffer) => { void appendFile(log, d) })
  child.stderr.on('data', (d: Buffer) => { void appendFile(log, d) })
  child.on('exit', (code) => { void writeFile(status, `${code ?? 1}\n`) })
  child.unref()
  const until = Date.now() + Number(wait) * 1000
  while (Date.now() < until && !(await readFile(status, 'utf8')).trim()) await new Promise((r) => setTimeout(r, 100))
  await new Promise((r) => setTimeout(r, 50))
  await tell()
  return 0
}

const keepAwake: Script = async (box, [quiet = '90', every = '15', answer = '20'], say, { signal }) => {
  const working = () => new Promise<number>((resolve) => {
    const child = spawn('superego', ['threads', '--json'], { env: { HOME: box.home, PATH: pathOf(box.home) }, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), Number(answer) * 1000)
    child.stdout.on('data', (d: Buffer) => { out += d })
    child.on('error', () => resolve(0))
    child.on('close', () => {
      clearTimeout(timer)
      try { resolve((JSON.parse(out) as { status?: { state?: string } }[]).filter((t) => t.status?.state === 'working').length) } catch { resolve(0) }
    })
  })
  let idle = 0
  let said = ''
  while (!signal.aborted) {
    const now = await working()
    if (now > 0) {
      idle = 0
      if (said !== 'working') { say(`working: ${now}\n`); said = 'working' }
    } else {
      if (said !== 'quiet') { say('quiet\n'); said = 'quiet' }
      if (idle >= Number(quiet)) { say(`nothing working for ${quiet}s\n`); return 0 }
      idle += Number(every)
    }
    await new Promise((r) => setTimeout(r, Number(every) * 1000))
  }
  return 1
}

const work: Script = async (box, [dir = '', base = 'main'], say) => {
  const sessions = (await readFile(join(box.home, 'who.txt'), 'utf8').catch(() => '')).split('\n').filter((line) => /^\S+\s+pts\//.test(line)).length
  const repo = join(box.home, dir)
  const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
  if (git('rev-parse', '--git-dir').status !== 0) { say(`${JSON.stringify({ branches: [], dirty: [], sessions })}\n`); return 0 }
  const bases = git('for-each-ref', '--format=%(refname)', `refs/heads/${base}`, 'refs/heads/main', 'refs/heads/master', 'refs/superego/mirrors').stdout.split('\n').filter(Boolean)
  const branches = git('for-each-ref', '--format=%(refname:short)', 'refs/heads').stdout.split('\n').filter(Boolean)
    .filter((b) => b !== base && b !== 'main' && b !== 'master')
    .filter((b) => !bases.some((ref) => git('merge-base', '--is-ancestor', `refs/heads/${b}`, ref).status === 0))
  const trees = git('worktree', 'list', '--porcelain').stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9))
  const dirty = trees.filter((tree) => spawnSync('git', ['-C', tree, 'status', '--porcelain'], { encoding: 'utf8' }).stdout.trim())
  say(`${JSON.stringify({ branches, dirty, sessions })}\n`)
  return 0
}

/** The stand-ins, by the script each stands for. */
export const STAND_INS: Record<string, Script> = { 'setup.sh': setup, 'resume.sh': resume, 'keep-awake.sh': keepAwake, 'work.sh': work }
