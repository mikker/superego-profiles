// The world cloud-machines' daemon tests run in: a real daemon, a stand-in for Cubicle's API (fake-cubicle.ts, whose Boxes are folders here
// and whose commands run for real in them, but for installing packages and Superego) and a stand-in for the core's
// half of it (the machines it adds, asleep and awake; the threads a machine shows). Creation step by step, setup and its
// failure, templates, retry and delete, sleep and wake, finished lanes, daemon restarts, and where the key goes.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach } from 'vitest'
import { testDaemon, testThread, type TestDaemon } from 'superego/testing'
import { RpcError, type Brought, type JobHandle, type JobQuestion, type MachineEntry, type MachineKind, type MachineOwner, type PlaceSpec, type PlaceStart, type ThreadInfo } from 'superego'
import { cloudMachinesExtension } from './daemon.ts'
import type { Engine, Host } from './engine.ts'
import { git as realGit, scriptArgv, type Git } from './local.ts'
import type { GitHubDeps } from './github.ts'
import { fakeCubicle, type FakeCubicle } from './fake-cubicle.ts'
import { ACTIONS, KEY, LABEL, VALUE, type MachineView, type Overview } from './shared.ts'

export const sh = promisify(execFile)
export const API_KEY = 'cbk_live_do-not-leak_0123456789'
export const MASTER_KEY = 'rails-master-key-from-the-environment'

export const git = (dir: string, ...args: string[]) => sh('git', ['-C', dir, '-c', 'user.name=Mikkel', '-c', 'user.email=m@example.com', ...args])

/** A repository with one commit of `files`, on main. */
export async function repo(files: Record<string, string>, executable: string[] = []) {
  // Its real path: a Mac's temporary folder is under a link, and git and pwd say the real one.
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'cm-repo-')))
  await git(dir, 'init', '-q', '-b', 'main')
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true })
    await writeFile(join(dir, name), text)
    if (executable.includes(name)) await chmod(join(dir, name), 0o755)
  }
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-qm', 'first')
  await git(dir, 'config', 'user.name', 'Mikkel')
  await git(dir, 'config', 'user.email', 'm@example.com')
  return dir
}

export const SETUP = `#!/usr/bin/env bash
set -euo pipefail
echo "==> Writing the injected Rails master key"
mkdir -p config
printf '%s\\n' "$RAILS_MASTER_KEY" > config/master.key
echo "setup ran $(date +%s%N)" >> "$HOME/setup.runs"
echo "cloud=$SUPEREGO_CLOUD"
`

export const flags = { snoozedWorking: false }

type Line = { target: string; label: string; kind?: MachineKind; thread?: string; owner?: string; state: 'connecting' | 'connected' | 'asleep' | 'waking' | 'disconnected'; problem?: string }

/**
 * The core's half, as far as this extension uses it: the machines it adds, each linked to only once its owner says it
 * runs, put to sleep, woken and deleted by asking its owner, one thing at a time; the threads a machine shows. It keeps
 * what it was told across a daemon's restart, as the core's database does.
 */
export function fakeHost(fake: FakeCubicle) {
  const links = new Map<string, Line>()
  const listeners = new Map<string, (threads: ThreadInfo[] | null) => void>()
  const shown = new Map<string, ThreadInfo[]>()
  const calls: { method: string; link: string; params: unknown }[] = []
  const answers: Record<string, (params: any) => unknown> = {}
  /** `stuck`: Superego there never answers. `lacking`: this Superego can't run machines. */
  const state: {
    stuck: boolean; lacking?: string; owner?: MachineOwner; owned: number
    /** What the core refuses, by what's asked and of which machine; or never answers. */
    broken?: (what: 'watch' | 'sleep' | 'refresh' | 'call' | 'own', link: string) => 'fails' | 'hangs' | undefined
  } = { stuck: false, owned: 0 }
  const meet = (what: 'watch' | 'sleep' | 'refresh' | 'call' | 'own', link: string): Promise<never> | undefined => {
    const how = state.broken?.(what, link)
    if (how === 'fails') throw new RpcError('broken', `${what} is broken for ${link}`)
    return how === 'hangs' ? new Promise<never>(() => {}) : undefined
  }
  const claims: { id: string; target: string }[] = []
  let made = 0
  /** What every question comes with. */
  const call = () => ({ signal: AbortSignal.timeout(60_000) })
  const line = (link: string) => { const l = links.get(link); if (!l) throw new Error(`no machine ${link}`); return l }
  async function link(id: string) {
    const l = links.get(id)
    if (!l || !state.owner) return
    try {
      const stands = await state.owner!.look(id, call())
      if (stands === 'gone') { links.delete(id); listeners.delete(id); return }
      if (stands === 'stopped') { l.state = 'asleep'; return }
      l.state = state.stuck ? 'connecting' : 'connected'
    } catch (error) { l.state = 'disconnected'; l.problem = String(error) }
  }
  async function stop(id: string) {
    const l = line(id)
    l.state = 'asleep'
    try { await state.owner!.stop(id, call()); delete l.problem } catch (error) { l.problem = `Still running, and may cost: ${error instanceof Error ? error.message : error}`; throw error }
  }
  const core = {
    async wake(id: string) {
      const l = line(id)
      calls.push({ method: 'wake', link: id, params: null })
      l.state = 'waking'
      try {
        await state.owner!.start(id, call())
        if (state.stuck) throw new Error("It didn't answer")
        l.state = 'connected'
        await state.owner!.started?.(id, call()).catch((error) => { l.problem = String(error) })
      } catch (error) { await stop(id).catch(() => {}); l.problem = String(error); throw error }
    },
    async refresh(id: string) {
      calls.push({ method: 'refresh', link: id, params: null })
      await state.owner!.start(id, call()); await state.owner!.stop(id, call()) },
    async delete(id: string) { await state.owner!.delete(id, call()); links.delete(id); listeners.delete(id) },
    /** Look again how one stands, as before its link is made again after a drop. */
    look: link,
  }
  const host: Partial<Host> = {
    add: async ({ target, label, kind, thread }) => {
      const id = `link-${++made}`
      links.set(id, { target, label, kind, ...(thread ? { thread } : {}), owner: 'cloud-machines', state: 'connecting' })
      // Asked how it stands at once, before whoever adds it has its id.
      void link(id)
      return id
    },
    own: (owner, claim) => {
      state.owner = owner
      state.owned++
      for (const c of claim) {
        claims.push({ id: c.id, target: c.target })
        const l = links.get(c.id)
        if (l && !l.owner && l.target === c.target) { l.owner = 'cloud-machines'; l.kind = c.kind }
      }
      for (const id of links.keys()) void link(id)
    },
    refresh: async (id) => { await meet('refresh', id); return core.refresh(id) },
    sleep: async (id) => {
      await meet('sleep', id)
      const l = line(id)
      calls.push({ method: 'sleep', link: id, params: null })
      if (shown.get(id)?.some((t) => t.status.state === 'working' || t.status.state === 'blocked') || flags.snoozedWorking) throw new RpcError('busy', 'a thread is working there')
      if (l.state !== 'connected') throw new RpcError('disconnected', 'not connected')
      await stop(id).catch(() => {})
    },
    remove: async (id) => { links.delete(id); listeners.delete(id) },
    entries: () => [...links].map(([id, l]) => ({
      id, label: l.label, state: l.state, ...(l.owner ? { owner: l.owner } : {}), ...(l.kind ? { kind: l.kind } : {}), ...(l.thread ? { thread: l.thread } : {}),
      ...(l.state === 'asleep' || l.state === 'waking' ? { sleep: { since: 0, ...(l.problem ? { problem: l.problem } : {}) } } : {}),
    }) as MachineEntry),
    watch: (link, listener) => {
      meet('watch', link)
      // As the core: a machine it hasn't got can't be watched.
      if (!links.has(link)) throw new RpcError('not_found', `No machine ${link} here`)
      listeners.set(link, listener)
      return () => listeners.delete(link)
    },
    call: async (link, method, params) => {
      await meet('call', link)
      calls.push({ method, link, params })
      if (answers[method]) return answers[method]!(params)
      if (method === 'agent.models') return { models: [{ value: 'anthropic/claude' }] }
      return null
    },
    gitUrl: (box, dir) => join(box.home, dir),
    lacking: () => state.lacking,
  }
  return {
    host, links, calls, answers, state, claims, core,
    /** Whether its threads are watched by the daemon there is now. */
    watched: (link: string) => listeners.has(link),
    /** A daemon that stopped watches nothing. */
    forget: () => listeners.clear(),
    show: (link: string, threads: ThreadInfo[] | null) => { if (threads) shown.set(link, threads); listeners.get(link)?.(threads) },
  }
}

/** A start's job as the core gives it: what it said, and its answers. */
export function fakeJob(id: string, answers: Record<string, string | ((question: JobQuestion) => string | Promise<string>)> = {}) {
  const controller = new AbortController()
  const said = { steps: [] as string[], log: '', asked: [] as JobQuestion[] }
  const job: JobHandle = {
    id, signal: controller.signal,
    step: (text) => { said.steps.push(text) },
    log: (text) => { said.log += text },
    ask: async (question) => {
      said.asked.push(question)
      const answer = Object.entries(answers).find(([key]) => question.id.startsWith(key))?.[1]
      if (!answer) throw new Error(`nobody answers ${question.id}`)
      return typeof answer === 'string' ? answer : answer(question)
    },
  }
  return { job, said, cancel: () => controller.abort(new Error('given up')) }
}

export const realGh = () => sh('sh', ['-c', 'command -v gh']).then(({ stdout }) => realpath(stdout.trim()), () => undefined)
/** A gh there, as its package would put one: this computer's own, if it has one, else one that says it's gh. */
export const installGh: FakeCubicle['scripts'][string] = async (box) => {
  const bin = join(box.home, '.local', 'share', 'mise', 'shims')
  await mkdir(bin, { recursive: true })
  const real = await realGh()
  await writeFile(join(bin, 'gh'), real ? `#!/bin/sh\nexec '${real}' "$@"\n` : '#!/bin/sh\necho "gh stands in"\n', { mode: 0o755 })
  return 0
}

/** The last look as a Box is paused: what's there compared as the real one does, and whatever a test says still runs there (~/busy). */
export const still: FakeCubicle['scripts'][string] = async (box, [line, , ...names], say) => {
  if (line === 'let-go') { await rm(join(box.home, 'held'), { force: true }); return 0 }
  const busy = await readFile(join(box.home, 'busy'), 'utf8').catch(() => '')
  const [command, ...args] = scriptArgv('inventory.py', ...names)
  const { stdout } = await sh(command!, args, { env: { ...process.env, HOME: box.home } })
  const same = createHash('sha256').update(stdout.trim()).digest('hex') === line
  if (!busy && same) await writeFile(join(box.home, 'held'), 'yes')
  say(busy ? `busy: ${busy}\n` : same ? 'same\n' : 'other\n')
  return 0
}

export type World = Awaited<ReturnType<typeof world>>
const worlds: { close(): Promise<void> }[] = []
afterEach(async () => { for (const w of worlds.splice(0)) await w.close() })

export async function world(options: { scripts?: FakeCubicle['scripts']; maxSnapshots?: number | null; idleMs?: number; graceMs?: number; landingMs?: number;  snapshotMs?: number; knownHosts?: string; createMs?: number; snapshotWaitMs?: number; release?: boolean; environments?: Record<string, Record<string, string>>; uploadMs?: number; github?: Pick<GitHubDeps, 'hosts' | 'timing'> } = {}) {
  const fake = await fakeCubicle({
    key: API_KEY, environments: options.environments ?? { app: { RAILS_MASTER_KEY: MASTER_KEY } }, createMs: options.createMs ?? 40, snapshotMs: options.snapshotMs ?? 40, waitMs: 10, ...(options.uploadMs ? { uploadMs: options.uploadMs } : {}),
    ...(options.maxSnapshots !== undefined ? { maxSnapshots: options.maxSnapshots } : {}),
    scripts: {
      // What sudo and the network would do there, done here as far as the rest needs it.
      'install-base.sh': async (box, _args, say) => {
        await mkdir(join(box.home, '.superego-cloud', 'superego'), { recursive: true })
        await git(join(box.home, '.superego-cloud', 'superego'), 'init', '-q', '-b', 'main')
        await git(join(box.home, '.superego-cloud', 'superego'), 'config', 'receive.denyCurrentBranch', 'updateInstead')
        say('==> Base ready\n')
        return 0
      },
      'install-superego.sh': async (box, _args, say) => {
        const { stdout } = await git(join(box.home, '.superego-cloud', 'superego'), 'rev-parse', 'HEAD')
        await writeFile(join(box.home, 'superego.installed'), stdout)
        say(`==> Superego ${stdout.slice(0, 7)} installed\n`)
        return 0
      },
      'join.sh': async (box) => {
        const { project, path } = JSON.parse(await readFile(join(box.home, '.superego-cloud', 'join.json'), 'utf8'))
        await writeFile(join(box.home, 'joined.json'), JSON.stringify({ project, path }))
        return 0
      },
      'install-gh.sh': installGh,
      'activate.sh': async (box) => { await writeFile(join(box.home, 'daemon.installed'), 'yes'); return 0 },
      // What only a Debian machine has to stop: here, whatever a test says it does.
      'quiet.sh': async (box) => { await writeFile(join(box.home, 'stilled'), 'yes'); return 0 },
      'still.py': still,
      'revive.sh': async (box) => { await rm(join(box.home, 'stilled'), { force: true }); return 0 },
      ...options.scripts,
    },
  })
  const superegoRepo = await repo({ 'package.json': '{"packageManager": "pnpm@12.14.0"}' })
  const app = await repo({ 'README.md': '# app', '.agents/setup': SETUP, '.agents/resume': '#!/usr/bin/env bash\necho resumed\n', '.gitignore': 'config/master.key\n' }, ['.agents/setup', '.agents/resume'])
  const machines = fakeHost(fake)
  /** `git`: this computer's, as the extension runs it: a test may have it do otherwise. */
  const handle: { engine?: Engine; place?: PlaceSpec; readFails?: () => void; git: Git } = { git: { run: (...args) => realGit.run(...args) } }
  const knownHosts = options.knownHosts ?? join(await mkdtemp(join(tmpdir(), 'cm-ssh-')), 'known_hosts')
  const extension = cloudMachinesExtension({
    superegoUrl: superegoRepo,
    cubicle: { base: fake.base, pollMs: 10, busyMs: 50, homeOf: fake.homeOf },
    host: machines.host, knownHosts, git: handle.git,
    timing: { tickMs: 60, pollMs: 20, leftMs: 100, refreshAgainMs: 300, removeAgainMs: 100, removeTries: 100, signMs: 500, graceMs: options.graceMs ?? 60_000, landingMs: options.landingMs ?? 60_000, snapshotMs: options.snapshotWaitMs ?? 5_000, quietSeconds: 1, keepAwakeEvery: 1, resumeWait: 2, ...(options.idleMs !== undefined ? { idleMs: options.idleMs } : { idleMs: 60_000 }) },
    ...(options.github ? { github: options.github } : {}),
    engine: (e) => { handle.engine = e },
    place: (spec) => { handle.place = spec },
    reading: () => handle.readFails?.(),
  })
  const daemon = await testDaemon({ extensions: [extension] })
  await daemon.setSecret(KEY.cubicle, API_KEY)
  // From the checkout, unless a test is about releases (the default, off).
  if (!options.release) await daemon.dispatch('settings.set', { key: KEY.fromSource, value: true })
  await daemon.dispatch('settings.set', { key: KEY.superego, value: superegoRepo })
  const project = await daemon.dispatch<{ id: string }>('project.create', { path: app, name: 'Acme App' })
  const overview = await daemon.watch<Overview>(VALUE)
  const w = {
    fake, daemon, machines, app, superegoRepo, project, overview, handle, knownHosts,
    box: (id: string) => [...fake.boxes.values()].find((b) => b.labels['superego-cloud-machine'] === id)!,
    engine: () => handle.engine!,
    machine: (id: string) => overview.value?.machines.find((m) => m.id === id),
    until: (id: string, check: (m: MachineView) => boolean, what: string, timeout = 30_000) =>
      overview.until((o) => { const m = o?.machines.find((x) => x.id === id); return Boolean(m && check(m)) }, what, timeout).then((o) => o.machines.find((x) => x.id === id)!),
    create: (params: Record<string, unknown> = {}) => daemon.dispatch<{ id: string; name: string }>(ACTIONS.create, { size: 'small', project: project.id, environment: 'app', ...params }),
    /** What the core gives a place as a thread starts there from `app` as it is now, on a branch of its own. */
    async start(id: string, title = 'Fix the dates', more: Partial<PlaceStart> = {}): Promise<PlaceStart> {
      const commit = (await git(app, 'rev-parse', 'HEAD')).stdout.trim()
      const branch = (await git(app, 'branch', '--show-current')).stdout.trim()
      return { id: `start.${id}`, title, cwd: app, project: project.id, from: { commit, branch }, branch: `superego/${title.toLowerCase().replace(/ /g, '-')}-${id}`, ...more }
    },
    rec: (id: string) => handle.engine!.kept().machines.find((m) => m.id === id)!,
    async close() {
      await daemon.close()
      await fake.close()
      await rm(superegoRepo, { recursive: true, force: true })
      await rm(app, { recursive: true, force: true })
    },
  }
  worlds.push(w)
  return w
}

export const working = (id: string, extra: Partial<ThreadInfo> = {}) => testThread({ id, title: id, status: { state: 'working' }, ...extra })
export const idle = (id: string, extra: Partial<ThreadInfo> = {}) => testThread({ id, title: id, status: { state: 'idle' }, ...extra })

export const at = async (dir: string, ...args: string[]) => (await git(dir, ...args)).stdout.trim()
export const commit = async (dir: string, name: string, text = name) => {
  await writeFile(join(dir, name), text)
  await git(dir, 'add', name)
  await git(dir, 'commit', '-qm', `add ${name}`)
  return at(dir, 'rev-parse', 'HEAD')
}

/** What an archive of a VM that's up answers. */
export const awake = (brought: Brought | 'start') => { if (brought === 'start') throw new Error('it asked for a VM that is up'); return brought }

/** A VM made for a thread, its checkout there and what the core would ask of it. */
export async function vm(id: string, options: Parameters<typeof world>[0] = {}) {
  const w = await world(options)
  await w.daemon.until(() => Boolean(w.machines.state.owner), 'owned')
  await writeFile(join(w.app, '.agents', 'setup'), '#!/usr/bin/env bash\ntrue\n')
  await git(w.app, 'commit', '-qam', 'a quiet setup')
  const start = await w.start(id)
  const { machine, cwd } = await w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)
  const { owner } = w.engine()
  const archive = (answers: Parameters<typeof fakeJob>[1] = {}, job = fakeJob('job', answers)) =>
    owner.archive({ machine, thread: idle('12'), threads: [idle('12')] }, job.job).then(awake)
  return { w, start, machine, cwd, owner, archive, home: w.app, branch: start.branch! }
}
export const has = (home: string, sha: string) => at(home, 'for-each-ref', '--count=1', '--contains', sha, 'refs/heads', 'refs/tags').catch(() => '')

export async function everythingSaid(w: World) {
  const files: string[] = []
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (!entry.name.startsWith('secrets')) files.push(await readFile(path, 'utf8').catch(() => ''))
    }
  }
  await walk(join(w.daemon.dataDir, 'extensions', 'cloud-machines'))
  const requests = w.fake.seen.map(({ auth: _, ...rest }) => JSON.stringify(rest))
  return [...files, ...requests, JSON.stringify(w.overview.seen), JSON.stringify([...w.fake.commands.values()].map((c) => c.argv))].join('\n')
}
