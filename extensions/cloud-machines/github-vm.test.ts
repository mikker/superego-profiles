// GitHub access from a VM's side, whole: Superego's own core at both ends over a real link, a real git and gh in the VM's
// home as box/github.sh sets them up, against a stand-in for github.com (fake-github.ts). A branch pushed and a pull
// request opened from a thread's checkout; and what's said, at once and with no prompt, when home can't be asked or says no.
//
// `superego ask-home` there is the VM's daemon asked over its socket by a few lines of Python; with CM_SUPEREGO=<a checkout>,
// that checkout's own command line.
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ThreadInfo } from 'superego'
import { testDaemon, type TestDaemon } from 'superego/testing'
import { cloudMachinesExtension } from './daemon.ts'
import type { Engine } from './engine.ts'
import { fakeCubicle } from './fake-cubicle.ts'
import { fakeGitHub } from './fake-github.ts'
import { ACTIONS, GITHUB, KEY, type GitHubView } from './shared.ts'
import { API_KEY, at, commit, git, installGh, realGh, repo } from './test-world.ts'

const cleanups: (() => unknown)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks() })

/** The command line there, reaching the VM's daemon at `socket`. */
const cli = (socket: string) => process.env.CM_SUPEREGO ? `#!/usr/bin/env bash
export SUPEREGO_SOCKET='${socket}' SUPEREGO_HOME="$HOME/.superego-test"
exec '${process.env.CM_NODE ?? 'node'}' '${process.env.CM_SUPEREGO}/app/bin/superego.ts' "$@"
` : `#!/usr/bin/env python3
import json, socket, sys
if '--help' in sys.argv: print('superego ask-home <question>'); sys.exit()
if sys.argv[1] == 'threads': print('[]'); sys.exit()
if sys.argv[1] != 'ask-home': sys.exit()
s = socket.socket(socket.AF_UNIX); s.settimeout(25)
def fail(words): print('superego: ' + words, file=sys.stderr); sys.exit(1)
try: s.connect('${socket}')
except OSError: fail('No daemon here.')
f = s.makefile('rw')
def call(id, method, params):
    f.write(json.dumps({'jsonrpc': '2.0', 'id': id, 'method': method, 'params': params}) + '\\n'); f.flush()
    for line in f:
        m = json.loads(line)
        if m.get('id') == id and 'method' not in m:
            if 'error' in m: fail(m['error']['message'] + '\\n' + (m['error'].get('data', {}).get('hint') or ''))
            return m['result']
call(1, 'hello', {'client': 'superego-cli', 'version': 2})
print(json.dumps(call(2, 'home.ask', {'name': sys.argv[2], 'params': json.load(sys.stdin)})))
`

/** Runs a command in a terminal of its own, says what it says, and ends as it does. */
const TERMINAL = `import os, pty, sys
pid, fd = pty.fork()
if pid == 0: os.execvp('bash', ['bash', '-c', sys.argv[1]])
while True:
    try: said = os.read(fd, 65536)
    except OSError: break
    if not said: break
    os.write(1, said)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`

async function setUp(origin = 'git@github.com:acme/app.git') {
  const dir = await mkdtemp(join(tmpdir(), 'cm-gh-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const hub = await fakeGitHub()
  cleanups.push(() => hub.close())
  const [tls, socket] = await Promise.all([hub.https(), hub.socket()])
  const daemons = new Map<string, TestDaemon>()
  const fake = await fakeCubicle({
    key: API_KEY,
    scripts: {
      'install-base.sh': async (box) => {
        const there = join(box.home, '.superego-cloud', 'superego')
        await mkdir(there, { recursive: true })
        await git(there, 'init', '-q', '-b', 'main')
        await git(there, 'config', 'receive.denyCurrentBranch', 'updateInstead')
        return 0
      },
      'install-gh.sh': installGh,
      // Its daemon's there already, so its command line knows where: not started on a real one before \`activate\`.
      'install-superego.sh': async (box) => {
        const daemon = await testDaemon({ model: 'echo' })
        daemons.set(box.id, daemon)
        cleanups.push(() => daemon.close())
        await writeFile(join(box.home, '.local', 'bin', 'superego'), cli(daemon.socket), { mode: 0o755 })
        return 0
      },
      'activate.sh': () => 0, 'quiet.sh': () => 0, 'revive.sh': () => 0, 'keep-awake.sh': () => 0,
      'join.sh': async (box) => { await daemons.get(box.id)!.dispatch('project.join', JSON.parse(await readFile(join(box.home, '.superego-cloud', 'join.json'), 'utf8'))); return 0 },
    },
  })
  cleanups.push(() => fake.close())
  const superego = await repo({ 'package.json': '{}' })
  const app = await repo({ 'README.md': '# app' })
  await git(app, 'remote', 'add', 'origin', origin)
  let engine!: Engine
  const home = await testDaemon({
    model: 'echo', owned: (target) => daemons.get(target.split('@')[0]!),
    extensions: [cloudMachinesExtension({
      superegoUrl: superego, cubicle: { base: fake.base, pollMs: 10, homeOf: fake.homeOf }, knownHosts: join(dir, 'known_hosts'), github: { hosts: hub.hosts, timing: { lookEvery: 50 } },
      host: { gitUrl: (box, folder) => join(box.home, folder) }, timing: { tickMs: 100, pollMs: 20, idleMs: 60_000, graceMs: 0 }, engine: (e) => { engine = e },
    })],
  })
  let up = true
  const stop = async () => { if (up) { up = false; await home.close() } }
  cleanups.push(stop)
  await home.setSecret(KEY.cubicle, API_KEY)
  await home.dispatch('settings.set', { key: KEY.fromSource, value: true })
  await home.dispatch('settings.set', { key: KEY.superego, value: superego })
  const project = await home.dispatch<{ id: string }>('project.create', { path: app, name: 'App' })
  const view = await home.watch<GitHubView>(GITHUB)
  const allow = (on: boolean) => home.dispatch(ACTIONS.githubAllow, { project: project.id, repository: 'acme/app', on })
  hub.install(['acme/app'])
  await hub.confirm((await home.dispatch<{ url: string }>(ACTIONS.githubConnect, {})).url)
  await view.until((v) => Boolean(v.apps[0]?.repositories?.length), 'installed')
  await allow(true)

  await home.until(async () => (await home.dispatch<{ id: string }[]>('place.list', { cwd: app })).some((p) => p.id === 'cloud-machines.cubicle'), 'the place offered')
  const start = await home.call<ThreadInfo>('thread.start', { cwd: app, title: 'Fix the dates', prompt: 'hello', place: 'cloud-machines.cubicle', requestId: 'r-1' })
  let where: { machine: string; thread: string } | null = null
  await home.until(async () => { where = await home.dispatch<typeof where>('thread.where', { machine: 'local', thread: start.id }).catch(() => null); return Boolean(where) && where!.machine !== 'local' }, 'the thread there', 60_000)
    .catch(async (error: Error) => { throw new Error(`${error.message}: ${JSON.stringify(engine.kept().machines.map((m) => [m.step, m.error]))}`) })
  const box = [...fake.boxes.values()][0]!
  const there = join(box.home, 'dev', 'app')
  // Where github.com is, for this git and gh.
  await git(there, 'config', '--file', join(box.home, '.gitconfig'), 'http.proxy', tls.proxy)
  await git(there, 'config', '--file', join(box.home, '.gitconfig'), 'http.sslCAInfo', tls.cert)
  await mkdir(join(box.home, '.config', 'gh'), { recursive: true })
  await writeFile(join(box.home, '.config', 'gh', 'config.yml'), `version: "1"\nhttp_unix_socket: ${socket}\n`)
  /** A command as an agent there runs it, in a terminal, so that whatever would ask can: what it said, how it ended, how long it took. */
  const run = (command: string, env: Record<string, string> = {}, cwd = there) => new Promise<{ code: number | null; out: string; ms: number }>((resolve) => {
    const began = Date.now()
    const child = spawn('python3', ['-c', TERMINAL, command], {
      cwd, stdio: ['ignore', 'pipe', 'pipe'],
      env: { HOME: box.home, PATH: `${box.home}/.local/bin:${box.home}/.local/share/mise/shims:/usr/local/bin:/usr/bin:/bin`, LANG: 'C.UTF-8', // This computer's own git settings, which no VM has.
        GIT_CONFIG_NOSYSTEM: '1', GH_TELEMETRY: '0', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', TERM: 'dumb', ...env },
    })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out: out.replace(/\r/g, ''), ms: Date.now() - began }) })
  })
  return { dir, hub, fake, home, stop, engine: () => engine, app, project, view, allow, box, there, run, machine: where!.machine, thread: where!.thread, relay: <T>(method: string, params: unknown = {}) => home.call<T>('relay.call', { machine: where!.machine, method, params }) }
}

/** Every file under `dir`, whatever it is. */
async function everything(dir: string): Promise<[string, string][]> {
  const found: [string, string][] = []
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...await everything(path))
    else if (entry.isFile()) found.push([path, await readFile(path, 'latin1').catch(() => '')])
  }
  return found
}

// A1: from the checkout as it was made there, its origin untouched.
it.each(['ssh://git@github.com/acme/app.git', 'ssh://git@ssh.github.com:443/acme/app.git', 'org-7@github.com:acme/app.git'])('pushes from a checkout whose origin here is %s', async (origin) => {
  for (const say of ['error', 'warn', 'log'] as const) vi.spyOn(console, say).mockImplementation(() => {})
  const s = await setUp(origin)
  const work = await commit(s.there, 'dates.txt')
  const pushed = await s.run('git push')
  expect(pushed.code, pushed.out).toBe(0)
  expect(await at(s.hub.dir('acme/app'), 'rev-parse', 'fix-the-dates')).toBe(work)
}, 120_000)

it('pushes the thread’s branch and opens a pull request from its checkout, with nothing kept there; and says why not, at once, when it may not', async () => {
  const said = (['error', 'warn', 'log'] as const).map((say) => vi.spyOn(console, say).mockImplementation(() => {}))
  const s = await setUp()
  // Its agents are told, where they read what stands.
  const instructions = await readFile(join(s.box.home, '.agents', 'AGENTS.md'), 'utf8')
  expect(instructions).toContain('gives `git push` and `gh` on this VM access to acme/app')
  expect(instructions).toContain('only when asked to')

  // The origin is the project's, an ssh address; the branch the thread's own, never pushed.
  const work = await commit(s.there, 'dates.txt')
  const pushed = await s.run('git push')
  expect(pushed.code, JSON.stringify([pushed, s.hub.seen.slice(-8)])).toBe(0)
  expect(pushed.out).toContain('fix-the-dates')
  expect(await at(s.hub.dir('acme/app'), 'rev-parse', 'fix-the-dates')).toBe(work)
  expect((await s.run('git fetch origin && git status -sb')).out).toContain('fix-the-dates...origin/fix-the-dates')
  expect(s.hub.given().map((t) => t.repositories)).toEqual([['acme/app']])

  if (await realGh()) {
    const read = await s.run('gh api repos/acme/app --jq .full_name')
    expect(read.out.trim(), read.out).toBe('acme/app')
    const opened = await s.run('gh pr create --title "Fix the dates" --body "They were off" --head fix-the-dates --base main')
    expect(opened.code, `${opened.out} ${JSON.stringify(s.hub.seen.slice(-6))}`).toBe(0)
    expect(s.hub.pulls).toMatchObject([{ repository: 'acme/app', title: 'Fix the dates', head: 'fix-the-dates', base: 'main', by: `${s.hub.apps[0]!.slug}[bot]` }])
    expect((await s.run('gh api repos/acme/app/issues/1/comments -f body=Done --jq .body')).out.trim()).toBe('Done')
    expect((await s.run('gh api repos/acme/app/commits/fix-the-dates/check-runs --jq ".check_runs[0].conclusion"')).out.trim()).toBe('success')
    // It isn't shown, nor git's setup changed to a gh that has none.
    const shown = await s.run('gh auth token')
    expect(shown).toMatchObject({ code: 4, out: 'Superego: The token here is made for each command by your computer, and isn\'t shown.\n' })
    expect((await s.run('gh auth setup-git')).out).toContain('already')
    // Another's repository, by gh: refused, not tried without.
    expect(await s.run('gh api repos/acme/secret -R acme/secret 2>&1 || true; gh pr list -R acme/secret')).toMatchObject({ code: 4, out: expect.stringContaining('alone, not acme/secret') })
    // A token the environment brought is what's used.
    expect((await s.run('gh api repos/acme/app', { GH_TOKEN: 'theirs' })).out).toContain('Bad credentials')
  }

  // Another repository there is, which nobody gave this VM: refused by home, before GitHub is asked.
  const other = await s.run('git push https://github.com/acme/secret.git HEAD:refs/heads/x')
  expect(other.code).not.toBe(0)
  expect(other.out).toContain('Superego: This VM’s GitHub access is for acme/app alone, not acme/secret.')
  expect(other.out).not.toMatch(/Username|Password/)

  // Another helper there is theirs: used, and never handed Superego's token to keep.
  const store = join(s.box.home, 'theirs')
  await writeFile(store, 'https://me:mine@github.com\n')
  const helper = `git config --global credential.helper "store --file=${store}"`
  expect((await s.run(`${helper}; printf 'protocol=https\\nhost=github.com\\npath=acme/app.git\\n\\n' | git credential fill`)).out).toContain('password=mine')
  await writeFile(store, '')
  const without = await s.run('git push origin HEAD:refs/heads/y')
  expect(without.code).not.toBe(0)
  expect(without.out).toContain('another credential helper')
  expect(await readFile(store, 'utf8')).toBe('')
  await s.run('git config --global --unset-all credential.helper')

  // Off: its agents are told, and a push says so, soon.
  await s.allow(false)
  const told = (words: string) => s.home.until(async () => (await readFile(join(s.box.home, '.agents', 'AGENTS.md'), 'utf8')).includes(words), `told: ${words}`)
  // Before the VM's own setup follows (or if it can't be reached to), a push says why not.
  const off = await s.run(`printf 'protocol=https\\nhost=github.com\\npath=acme/app.git\\n\\n' | ${join(s.box.home, '.superego-cloud', 'github')} git get`)
  if (!off.out.includes('No such file')) expect(off.out).toContain('Superego: GitHub access is off for App: turn it on in its project settings, on your computer.')
  // Then git there is as it would be without any of this.
  await told('GitHub access is off for this VM')
  expect((await s.run('git config --get-regexp "github"')).out).not.toContain('superego')
  expect(await at(s.there, 'ls-remote', '--get-url', 'origin')).toBe(await at(s.app, 'remote', 'get-url', 'origin'))
  await s.allow(true)
  await told('access to acme/app')
  expect((await s.run('git push origin HEAD:refs/heads/z')).code).toBe(0)

  // A thread's shell there may; one at home, or a window for the VM, never.
  await expect(s.relay('home.ask', { name: 'cloud-machines.github' })).rejects.toMatchObject({ kind: 'invalid' })
  await expect(s.home.call('home.ask', { name: 'cloud-machines.github' })).rejects.toMatchObject({ kind: 'no_home' })

  // This computer gone: at once, one line, no prompt, for git and gh; and what was given is over.
  await s.stop()
  expect(s.hub.good()).toEqual([])
  const words = /Superego: The computer this machine belongs to (isn't connected|went)[^\n]*asleep or offline\. Try again once it’s back\.\n/
  const away = await s.run('git push origin HEAD:refs/heads/w')
  expect(away.code).not.toBe(0)
  expect(away.out).toMatch(words)
  expect(away.out).not.toMatch(/Username|Password/)
  expect(away.ms).toBeLessThan(8_000)
  const awayGh = await s.run('gh pr list')
  expect(awayGh.code).toBe(4)
  expect(awayGh.out).toMatch(words)

  // Not one of them is anywhere: here, there, in a transcript, a template, or git's own settings.
  const secrets = [...s.hub.tokens.keys()].flatMap((t) => [t, t.split('.')[1]!])
  const files = [...await everything(s.home.dataDir), ...await everything(s.fake.root), ...await everything(s.dir)]
  expect(files.some(([path]) => path.endsWith(join('app', '.git', 'config')))).toBe(true)
  const all: [string, string][] = [...files, ['console', JSON.stringify(said.map((spy) => spy.mock.calls))], ['commands', JSON.stringify([...s.fake.commands.values()].map((c) => [c.argv, Buffer.concat(c.out).toString()]))]]
  for (const [where, text] of all) for (const secret of [...secrets, s.hub.apps[0]!.key.split('\n')[5]!]) expect(text.includes(secret), where).toBe(false)
}, 240_000)
