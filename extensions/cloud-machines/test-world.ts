// The world cloud-machines' daemon tests run in: a real daemon, a stand-in for Cubicle's API (fake-cubicle.ts, whose Boxes are folders here
// and whose commands run for real in them, but for installing packages and Superego) and a stand-in for the machines
// list (the links it adds, enables and disables; the threads a machine shows). Creation step by step, setup and its
// failure, templates, retry and delete, sleep and wake, finished lanes, daemon restarts, and where the key goes.
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach } from 'vitest'
import { testDaemon, testThread, type TestDaemon } from 'superego/testing'
import type { MachineEntry, ThreadInfo } from 'superego'
import { cloudMachinesExtension } from './daemon.ts'
import type { Engine, Host } from './engine.ts'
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

/**
 * The machines list, as far as this extension uses it: links added, enabled and disabled (a disabled one's watch hears
 * `null`, as Superego's does); threads shown; and, like Superego's reconnect over Cubicle's ssh gateway, an enabled
 * link starting its paused Box.
 */
export function fakeHost(fake: FakeCubicle) {
  const links = new Map<string, { target: string; label: string; enabled: boolean }>()
  const listeners = new Map<string, (threads: ThreadInfo[] | null) => void>()
  const calls: { method: string; link: string; params: unknown }[] = []
  const answers: Record<string, (params: any) => unknown> = {}
  /** Superego there never answers: its link stays connecting. */
  const state = { stuck: false }
  const reconnect = setInterval(() => {
    for (const l of links.values()) if (l.enabled) fake.connect(l.target.split('@')[0]!)
  }, 20)
  const host: Partial<Host> = {
    add: async (target, label) => { const id = `link-${links.size + 1}`; links.set(id, { target, label, enabled: true }); return id },
    update: async (link, enabled) => {
      const l = links.get(link)
      if (!l) throw new Error(`no machine ${link}`)
      l.enabled = enabled
      calls.push({ method: enabled ? 'enable' : 'disable', link, params: null })
      if (!enabled) listeners.get(link)?.(null)
    },
    remove: async (link) => { links.delete(link); listeners.delete(link) },
    entry: (link) => {
      const l = links.get(link)
      return l ? { id: link, label: l.label, state: !l.enabled ? 'disabled' : state.stuck ? 'connecting' : 'connected' } as MachineEntry : undefined
    },
    watch: (link, listener) => { listeners.set(link, listener); return () => listeners.delete(link) },
    call: async (link, method, params) => {
      calls.push({ method, link, params })
      if (answers[method]) return answers[method]!(params)
      if (method === 'thread.list') return flags.snoozedWorking ? [testThread({ id: 's1', status: { state: 'working' } })] : []
      if (method === 'agent.models') return { models: [{ value: 'anthropic/claude' }] }
      return null
    },
    gitUrl: (box, dir) => join(box.home, dir),
  }
  return {
    host, links, calls, answers, state, stop: () => clearInterval(reconnect),
    show: (link: string, threads: ThreadInfo[] | null) => listeners.get(link)?.(threads),
  }
}

export type World = Awaited<ReturnType<typeof world>>
const worlds: { close(): Promise<void> }[] = []
afterEach(async () => { for (const w of worlds.splice(0)) await w.close() })

export async function world(options: { scripts?: FakeCubicle['scripts']; maxSnapshots?: number | null; idleMs?: number; graceMs?: number; landingMs?: number; connectMs?: number; snapshotMs?: number; knownHosts?: string; createMs?: number; snapshotWaitMs?: number; release?: boolean } = {}) {
  const fake = await fakeCubicle({
    key: API_KEY, environments: { app: { RAILS_MASTER_KEY: MASTER_KEY } }, createMs: options.createMs ?? 40, snapshotMs: options.snapshotMs ?? 40, waitMs: 10,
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
      'activate.sh': async (box) => { await writeFile(join(box.home, 'daemon.installed'), 'yes'); return 0 },
      ...options.scripts,
    },
  })
  const superegoRepo = await repo({ 'package.json': '{"packageManager": "pnpm@12.14.0"}' })
  const app = await repo({ 'README.md': '# app', '.agents/setup': SETUP, '.agents/resume': '#!/usr/bin/env bash\necho resumed\n', '.gitignore': 'config/master.key\n' }, ['.agents/setup', '.agents/resume'])
  const machines = fakeHost(fake)
  const handle: { engine?: Engine } = {}
  const knownHosts = options.knownHosts ?? join(await mkdtemp(join(tmpdir(), 'cm-ssh-')), 'known_hosts')
  const extension = cloudMachinesExtension({
    superegoUrl: superegoRepo,
    cubicle: { base: fake.base, pollMs: 10, busyMs: 50, homeOf: fake.homeOf },
    host: machines.host, knownHosts,
    timing: { tickMs: 60, pollMs: 20, connectMs: options.connectMs ?? 3_000, graceMs: options.graceMs ?? 60_000, landingMs: options.landingMs ?? 60_000, snapshotMs: options.snapshotWaitMs ?? 5_000, quietSeconds: 1, keepAwakeEvery: 1, resumeWait: 2, ...(options.idleMs !== undefined ? { idleMs: options.idleMs } : { idleMs: 60_000 }) },
    engine: (e) => { handle.engine = e },
  })
  const daemon = await testDaemon({ extensions: [extension] })
  await daemon.setSecret(KEY.apiKey, API_KEY)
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
    until: (id: string, check: (m: MachineView) => boolean, what: string, timeout = 15_000) =>
      overview.until((o) => { const m = o?.machines.find((x) => x.id === id); return Boolean(m && check(m)) }, what, timeout).then((o) => o.machines.find((x) => x.id === id)!),
    create: (params: Record<string, unknown> = {}) => daemon.dispatch<{ id: string; name: string }>(ACTIONS.create, { size: 'small', project: project.id, environment: 'app', ...params }),
    rec: (id: string) => handle.engine!.kept().machines.find((m) => m.id === id)!,
    async close() {
      machines.stop()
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
