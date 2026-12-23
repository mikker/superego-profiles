// cloud-machines against a real daemon, a stand-in for Cubicle's API (fake-cubicle.ts, whose Boxes are folders here
// and whose commands run for real in them, but for installing packages and Superego) and a stand-in for the machines
// list (the links it adds, enables and disables; the threads a machine shows). Creation step by step, setup and its
// failure, templates, retry and delete, sleep and wake, finished lanes, daemon restarts, and where the key goes.
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { testDaemon, testThread, type TestDaemon } from 'superego/testing'
import type { MachineEntry, ThreadInfo } from 'superego'
import { cloudMachinesExtension } from './daemon.ts'
import type { Engine, Host } from './engine.ts'
import { fakeCubicle, type FakeCubicle } from './fake-cubicle.ts'
import { ACTIONS, KEY, LABEL, VALUE, type MachineView, type Overview } from './shared.ts'

const sh = promisify(execFile)
const API_KEY = 'cbk_live_do-not-leak_0123456789'
const MASTER_KEY = 'rails-master-key-from-the-environment'

const git = (dir: string, ...args: string[]) => sh('git', ['-C', dir, '-c', 'user.name=Mikkel', '-c', 'user.email=m@example.com', ...args])

/** A repository with one commit of `files`, on main. */
async function repo(files: Record<string, string>, executable: string[] = []) {
  const dir = await mkdtemp(join(tmpdir(), 'cm-repo-'))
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

const SETUP = `#!/usr/bin/env bash
set -euo pipefail
echo "==> Writing the injected Rails master key"
mkdir -p config
printf '%s\\n' "$RAILS_MASTER_KEY" > config/master.key
echo "setup ran $(date +%s%N)" >> "$HOME/setup.runs"
echo "cloud=$SUPEREGO_CLOUD"
`

let snoozedWorking = false

/** The machines list, as far as this extension uses it: links added, enabled and disabled; threads shown. */
function fakeHost() {
  const links = new Map<string, { target: string; label: string; enabled: boolean }>()
  const listeners = new Map<string, (threads: ThreadInfo[] | null) => void>()
  const calls: { method: string; link: string; params: unknown }[] = []
  const host: Partial<Host> = {
    add: async (target, label) => { const id = `link-${links.size + 1}`; links.set(id, { target, label, enabled: true }); return id },
    update: async (link, enabled) => { const l = links.get(link); if (!l) throw new Error(`no machine ${link}`); l.enabled = enabled; calls.push({ method: enabled ? 'enable' : 'disable', link, params: null }) },
    remove: async (link) => { links.delete(link); listeners.delete(link) },
    entry: (link) => {
      const l = links.get(link)
      return l ? { id: link, label: l.label, state: l.enabled ? 'connected' : 'disabled' } as MachineEntry : undefined
    },
    watch: (link, listener) => { listeners.set(link, listener); return () => listeners.delete(link) },
    call: async (link, method, params) => {
      calls.push({ method, link, params })
      return method === 'thread.list' ? (snoozedWorking ? [testThread({ id: 's1', status: { state: 'working' } })] : []) : null
    },
    gitUrl: (box, dir) => join(box.home, dir),
  }
  return { host, links, calls, show: (link: string, threads: ThreadInfo[] | null) => listeners.get(link)?.(threads) }
}

type World = Awaited<ReturnType<typeof world>>
const worlds: { close(): Promise<void> }[] = []
afterEach(async () => { for (const w of worlds.splice(0)) await w.close() })

async function world(options: { scripts?: FakeCubicle['scripts']; maxSnapshots?: number | null; idleMs?: number; graceMs?: number } = {}) {
  const fake = await fakeCubicle({
    key: API_KEY, environments: { app: { RAILS_MASTER_KEY: MASTER_KEY } }, env: { CLOUD_MACHINES_NO_SYSTEMD: '1' },
    ...(options.maxSnapshots !== undefined ? { maxSnapshots: options.maxSnapshots } : {}),
    scripts: {
      // What sudo and the network would do there, done here as far as the rest needs it.
      'install-base.sh': async (box, _args, say) => {
        await mkdir(join(box.home, 'dev', 'superego'), { recursive: true })
        await git(join(box.home, 'dev', 'superego'), 'init', '-q', '-b', 'main')
        await git(join(box.home, 'dev', 'superego'), 'config', 'receive.denyCurrentBranch', 'updateInstead')
        say('==> Base ready\n')
        return 0
      },
      'install-superego.sh': async (box, _args, say) => {
        const { stdout } = await git(join(box.home, 'dev', 'superego'), 'rev-parse', 'HEAD')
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
  const machines = fakeHost()
  const handle: { engine?: Engine } = {}
  const extension = cloudMachinesExtension({
    cubicle: { base: fake.base, pollMs: 10, homeOf: fake.homeOf },
    host: machines.host,
    timing: { tickMs: 60, pollMs: 20, connectMs: 3_000, graceMs: options.graceMs ?? 60_000, quietSeconds: 1, keepAwakeEvery: 1, resumeWait: 2, ...(options.idleMs !== undefined ? { idleMs: options.idleMs } : { idleMs: 60_000 }) },
    engine: (e) => { handle.engine = e },
  })
  const daemon = await testDaemon({ extensions: [extension] })
  await daemon.setSecret(KEY.apiKey, API_KEY)
  await daemon.dispatch('settings.set', { key: KEY.superego, value: superegoRepo })
  const project = await daemon.dispatch<{ id: string }>('project.create', { path: app, name: 'Acme App' })
  const overview = await daemon.watch<Overview>(VALUE)
  const w = {
    fake, daemon, machines, app, superegoRepo, project, overview, handle,
    engine: () => handle.engine!,
    machine: (id: string) => overview.value?.machines.find((m) => m.id === id),
    until: (id: string, check: (m: MachineView) => boolean, what: string, timeout = 15_000) =>
      overview.until((o) => { const m = o?.machines.find((x) => x.id === id); return Boolean(m && check(m)) }, what, timeout).then((o) => o.machines.find((x) => x.id === id)!),
    create: (params: Record<string, unknown> = {}) => daemon.dispatch<{ id: string; name: string }>(ACTIONS.create, { size: 'small', project: project.id, environment: 'app', ...params }),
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

const working = (id: string, extra: Partial<ThreadInfo> = {}) => testThread({ id, title: id, status: { state: 'working' }, ...extra })
const idle = (id: string, extra: Partial<ThreadInfo> = {}) => testThread({ id, title: id, status: { state: 'idle' }, ...extra })

async function everythingSaid(w: World) {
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

it('makes a machine for a project: a labelled Box, Superego and the checkout pushed, setup run with the environment, the project joined; the key nowhere else', async () => {
  const said = vi.spyOn(console, 'error')
  const logged = vi.spyOn(console, 'log')
  const w = await world()
  const { id, name } = await w.create()
  const m = await w.until(id, (m) => m.shown === 'awake', 'awake')
  expect(name).toMatch(/^acme-app-/)
  expect(m.steps.map((s) => `${s.step}:${s.state}`)).toEqual([
    'box:done', 'claim:done', 'tools:done', 'superego:done', 'base-template:done', 'checkout:done', 'setup:done',
    'project-template:skipped', 'daemon:done', 'resume:done', 'discard:skipped',
  ])
  expect(m.setup).toMatchObject({ state: 'ok', code: 0 })
  expect(m.warnings).toEqual([])

  const box = [...w.fake.boxes.values()][0]!
  expect(box.labels[LABEL]).toBe((await w.daemon.call<{ id: string }>('machine.info').catch(() => null))?.id ?? box.labels[LABEL])
  expect(box.labels).toMatchObject({ 'superego-cloud-machine': id })
  expect(box.environment).toBe('app')
  expect(box.pauseOnIdleSeconds).toBe(300)
  // Superego and the project, pushed over git; the project's setup ran with the environment's variables.
  expect(await readFile(join(box.home, 'superego.installed'), 'utf8')).toBe((await git(w.superegoRepo, 'rev-parse', 'HEAD')).stdout)
  expect(await readFile(join(box.home, 'dev', 'acme-app', 'README.md'), 'utf8')).toBe('# app')
  expect(await readFile(join(box.home, 'dev', 'acme-app', 'config', 'master.key'), 'utf8')).toBe(`${MASTER_KEY}\n`)
  expect(await readFile(join(box.home, '.gitconfig'), 'utf8')).toContain('m@example.com')
  // A machine: added by its ssh address, joined to the project at the checkout's folder there.
  expect([...w.machines.links.values()]).toEqual([{ target: `${box.id}@ssh.cubicle.test`, label: name, enabled: true }])
  expect(w.machines.calls.find((c) => c.method === 'project.join')).toMatchObject({ params: { project: { id: w.project.id }, path: join(box.home, 'dev', 'acme-app') } })
  // The base template: saved from a clean Box before it became a machine; no project template (not chosen).
  expect([...w.fake.snapshots.values()].map((s) => s.name)).toEqual([expect.stringMatching(/^sgcm-base-[0-9a-f]{7}$/)])
  expect(w.overview.value.templates).toEqual([expect.objectContaining({ kind: 'base', size: 'small' })])
  // The setup log, kept here.
  const log = await w.daemon.call<{ text: string }>('cloud-machines.log', { id, kind: 'setup' })
  expect(log.text).toContain('Writing the injected Rails master key')
  expect(log.text).toContain('cloud=1')
  // The key: only ever the Authorization header.
  expect(w.fake.seen.every((s) => s.auth === `Bearer ${API_KEY}`)).toBe(true)
  const everything = await everythingSaid(w)
  expect(everything).not.toContain(API_KEY)
  expect([...said.mock.calls, ...logged.mock.calls].flat().join('\n')).not.toContain(API_KEY)
  for (const b of w.fake.boxes.values()) expect(await sh('grep', ['-rl', API_KEY, b.home]).then(() => 'found', () => 'none')).toBe('none')
}, 30_000)

it('starts the next machine from the base template, and with templates chosen saves the project’s, which the one after starts from', async () => {
  const w = await world()
  const first = await w.create()
  await w.until(first.id, (m) => m.shown === 'awake', 'first awake')
  const second = await w.create({ saveTemplate: true })
  const m2 = await w.until(second.id, (m) => m.shown === 'awake', 'second awake')
  expect(m2.steps.find((s) => s.step === 'box')?.note).toBe('from the base template')
  expect(m2.steps.filter((s) => s.state === 'skipped').map((s) => s.step)).toEqual(['tools', 'superego', 'base-template', 'discard'])
  expect(m2.steps.find((s) => s.step === 'project-template')).toMatchObject({ state: 'done', note: 'saved' })
  // Chosen once, remembered for the project.
  const options = await w.daemon.call<{ projects: { id: string; saveTemplate?: boolean; environment?: string }[] }>('cloud-machines.options')
  expect(options.projects.find((p) => p.id === w.project.id)).toMatchObject({ saveTemplate: true, environment: 'app' })
  const snaps = [...w.fake.snapshots.values()]
  expect(snaps.map((s) => s.name).sort()).toEqual([expect.stringMatching(/^sgcm-acme-app-/), expect.stringMatching(/^sgcm-base-/)])
  // The template has no machine's data and no setup log; the secret setup wrote is in it, as the user was told.
  const project = snaps.find((s) => s.name.startsWith('sgcm-acme-app'))!
  await expect(readdir(join(project.dir, '.superego'))).rejects.toThrow()
  await expect(readdir(join(project.dir, '.superego-cloud', 'logs'))).rejects.toThrow()
  expect(await readFile(join(project.dir, 'dev', 'acme-app', 'config', 'master.key'), 'utf8')).toBe(`${MASTER_KEY}\n`)

  const third = await w.create()
  const m3 = await w.until(third.id, (m) => m.shown === 'awake', 'third awake')
  expect(m3.steps.find((s) => s.step === 'box')?.note).toBe('from the project template')
  expect(m3.steps.find((s) => s.step === 'setup')).toMatchObject({ state: 'skipped', note: 'the template is current' })
  // A new commit to .agents/setup: the template is no longer current, and setup runs on top of it.
  await writeFile(join(w.app, '.agents', 'setup'), `${SETUP}echo changed\n`)
  await git(w.app, 'commit', '-qam', 'setup changed')
  const fourth = await w.create()
  const m4 = await w.until(fourth.id, (m) => m.shown === 'awake', 'fourth awake')
  expect(m4.steps.find((s) => s.step === 'setup')).toMatchObject({ state: 'done' })
}, 60_000)

it('leaves a machine whose setup failed usable, says so with the log and Run again, and never saves it as a template', async () => {
  const w = await world()
  await writeFile(join(w.app, '.agents', 'setup'), '#!/usr/bin/env bash\necho "ERROR: The Rails master key is required" >&2\nexit 1\n')
  await git(w.app, 'commit', '-qam', 'needs a key')
  const { id } = await w.create({ saveTemplate: true, environment: undefined })
  const m = await w.until(id, (m) => m.shown === 'setup failed', 'setup failed')
  expect(m.warnings).toContain('.agents/setup exited 1')
  expect(m.steps.find((s) => s.step === 'project-template')).toMatchObject({ state: 'skipped' })
  expect(m.steps.find((s) => s.step === 'daemon')).toMatchObject({ state: 'done' })
  expect([...w.fake.snapshots.values()].map((s) => s.name)).toEqual([expect.stringMatching(/^sgcm-base-/)])
  expect((await w.daemon.call<{ text: string }>('cloud-machines.log', { id, kind: 'setup' })).text).toContain('The Rails master key is required')

  // Fixed, and run again on the machine: ok now, and still no template (a machine's disk never becomes one).
  await writeFile(join(w.app, '.agents', 'setup'), SETUP)
  const box = [...w.fake.boxes.values()][0]!
  await writeFile(join(box.home, 'dev', 'acme-app', '.agents', 'setup'), '#!/usr/bin/env bash\necho fixed\n')
  await w.daemon.dispatch(ACTIONS.setup, { id })
  await w.until(id, (m) => m.shown === 'awake' && m.setup?.state === 'ok', 'set up')
  expect(w.fake.snapshots.size).toBe(1)
}, 30_000)

it('never runs setup on a machine it didn’t make, and never touches a Box without its label', async () => {
  const w = await world()
  const trial = await w.fake.addBox({ name: 'superego-trial' })
  const someone = await w.fake.addBox({ name: 'someone-else', labels: { [LABEL]: 'another-machine' } })
  // Not one of its machines: a machine of the list, this computer, or nothing.
  for (const id of ['link-1', 'local', trial.id, 'superego-trial']) {
    await expect(w.daemon.dispatch(ACTIONS.setup, { id })).rejects.toThrow(/No cloud machine/)
    await expect(w.daemon.dispatch(ACTIONS.remove, { id })).rejects.toThrow(/No cloud machine/)
  }
  const { id } = await w.create()
  await w.until(id, (m) => m.shown === 'awake', 'awake')
  await w.engine().tick()
  // Its Box loses its label (relabelled elsewhere): from then on it's left alone, setup and delete refused.
  const box = [...w.fake.boxes.values()].find((b) => b.labels['superego-cloud-machine'] === id)!
  const before = w.fake.commandsOf(box.id).length
  box.labels = {}
  await expect(w.daemon.dispatch(ACTIONS.setup, { id })).rejects.toThrow()
  await w.until(id, (m) => m.warnings.some((x) => /didn't run|isn't a Box/.test(x)) || m.setup?.state === 'failed', 'refused', 5_000).catch(() => undefined)
  await expect(w.daemon.dispatch(ACTIONS.remove, { id })).rejects.toThrow(/isn't a Box this machine's cloud-machines made/)
  expect(w.fake.commandsOf(box.id).length).toBe(before)
  expect(w.fake.boxes.has(box.id)).toBe(true)
  // The others: never named in a request.
  const touched = w.fake.seen.filter((s) => s.path.includes(trial.id) || s.path.includes(someone.id) || s.path.includes('superego-trial') || s.path.includes('someone-else'))
  expect(touched).toEqual([])
  expect(w.fake.boxes.get(trial.id)?.state).toBe('running')
  expect(w.fake.boxes.get(someone.id)?.state).toBe('running')
}, 30_000)

it('pauses a Box whose creation failed, then retries from the step that failed, or deletes it all', async () => {
  let failures = 1
  const w = await world({
    scripts: {
      'install-superego.sh': async (box, _args, say) => {
        if (failures-- > 0) { say('pnpm install: ERR_PNPM_FETCH_503\n'); return 1 }
        await writeFile(join(box.home, 'superego.installed'), 'yes')
        return 0
      },
    },
  })
  const { id } = await w.create()
  const failed = await w.until(id, (m) => m.shown === 'failed', 'failed')
  expect(failed.error).toBe('Installing Superego failed: exited 1; its log says why')
  expect(failed.steps.find((s) => s.step === 'superego')).toMatchObject({ state: 'failed' })
  const box = [...w.fake.boxes.values()][0]!
  expect(box.state).toBe('paused')
  expect((await w.daemon.call<{ text: string }>('cloud-machines.log', { id, kind: 'create' })).text).toContain('Installing Superego failed')

  await w.daemon.dispatch(ACTIONS.retry, { id })
  await w.until(id, (m) => m.shown === 'awake', 'awake after retry')
  expect(w.fake.boxes.size).toBe(1)
  expect(w.fake.seen.filter((s) => s.method === 'POST' && s.path === '/v1/boxes')).toHaveLength(1)

  // Another fails, and is deleted: its Box, its link and its record gone.
  w.fake.scripts['claim.sh'] = (_box, _args, say) => { say('no space left on device\n'); return 1 }
  const other = await w.create()
  await w.until(other.id, (m) => m.shown === 'failed', 'second failed')
  await w.daemon.dispatch(ACTIONS.remove, { id: other.id })
  await w.overview.until((o) => !o.machines.some((m) => m.id === other.id), 'gone')
  expect(w.fake.boxes.size).toBe(1)
  // And the one that works, deleted: its machine taken off the list too.
  await w.daemon.dispatch(ACTIONS.remove, { id })
  await w.overview.until((o) => o.machines.length === 0, 'all gone')
  expect(w.fake.boxes.size).toBe(0)
  expect(w.machines.links.size).toBe(0)
}, 30_000)

it('picks up where it was after a daemon restart in the middle of creation and of setup, running nothing twice', async () => {
  const w = await world()
  const release = w.fake.hold('setup.sh')
  const { id } = await w.create()
  await w.until(id, (m) => m.shown === 'setting up', 'setting up')
  await w.daemon.until(() => [...w.fake.commands.values()].some((c) => c.argv[3] === 'setup.sh'), 'setup started')
  await w.daemon.restart()
  release()
  await w.until(id, (m) => m.shown === 'awake', 'awake after restart', 20_000)
  const box = [...w.fake.boxes.values()][0]!
  expect(w.fake.commandsOf(box.id).filter((c) => c.argv[3] === 'setup.sh')).toHaveLength(1)
  expect((await readFile(join(box.home, 'setup.runs'), 'utf8')).trim().split('\n')).toHaveLength(1)
  expect(w.fake.boxes.size).toBe(1)
  expect((await w.daemon.call<{ text: string }>('cloud-machines.log', { id, kind: 'setup' })).text).toContain('Writing the injected Rails master key')

  // In the middle of making the Box itself: the same Box (its create is idempotent), not a second.
  const releaseBase = w.fake.hold('claim.sh')
  const second = await w.create()
  await w.daemon.until(() => w.fake.boxes.size === 2, 'second Box')
  await w.daemon.restart()
  releaseBase()
  await w.until(second.id, (m) => m.shown === 'awake', 'second awake', 20_000)
  expect(w.fake.boxes.size).toBe(2)
}, 60_000)

it('keeps a Box awake while its agents work, never sleeps it while one works or waits on you, sleeps it once idle, and wakes it', async () => {
  const w = await world({ idleMs: 400 })
  const { id } = await w.create()
  const m = await w.until(id, (m) => m.shown === 'awake', 'awake')
  const box = [...w.fake.boxes.values()][0]!
  const link = m.link!
  await writeFile(join(box.home, 'threads.json'), JSON.stringify([{ id: 't1', status: { state: 'working' } }]))
  w.machines.show(link, [working('t1')])
  await w.daemon.until(() => w.fake.commandsOf(box.id).some((c) => c.argv[3] === 'keep-awake.sh' && c.state === 'running'), 'keep-awake running')
  await expect(w.daemon.dispatch(ACTIONS.sleep, { id })).rejects.toThrow(/Not now: a thread there is working/)
  await new Promise((r) => setTimeout(r, 900))
  expect(w.machines.links.get(link)!.enabled).toBe(true)
  expect(box.state).toBe('running')
  // Waiting on you: not working, and still not let sleep.
  await writeFile(join(box.home, 'threads.json'), '[]')
  w.machines.show(link, [testThread({ id: 't1', status: { state: 'blocked', msg: 'Which one?' } })])
  await w.daemon.until(() => !w.fake.commandsOf(box.id).some((c) => c.argv[3] === 'keep-awake.sh' && c.state === 'running'), 'keep-awake ended', 10_000)
  await new Promise((r) => setTimeout(r, 900))
  expect(w.machines.links.get(link)!.enabled).toBe(true)
  await expect(w.daemon.dispatch(ACTIONS.sleep, { id })).rejects.toThrow(/waits on you/)
  // A snoozed thread working (out of the list the watch follows): asked for apart, and it holds the machine up too.
  w.machines.show(link, [idle('t1')])
  snoozedWorking = true
  await expect(w.daemon.dispatch(ACTIONS.sleep, { id })).rejects.toThrow(/a snoozed thread there is working/)
  snoozedWorking = false
  // Answered and done: it sleeps, the machine disabled first so Superego's reconnect doesn't wake it, its work noted.
  const asleep = await w.until(id, (m) => m.shown === 'asleep', 'asleep', 10_000)
  expect(w.machines.links.get(link)!.enabled).toBe(false)
  expect(box.state).toBe('paused')
  expect(asleep.work).toMatchObject({ branches: [], dirty: [] })
  const order = w.machines.calls.filter((c) => c.method === 'disable').length
  expect(order).toBe(1)
  // Wake: started, enabled, .agents/resume run.
  await w.daemon.dispatch(ACTIONS.wake, { id })
  await w.until(id, (m) => m.shown === 'awake', 'awake again')
  expect(box.state).toBe('running')
  expect(w.machines.links.get(link)!.enabled).toBe(true)
  expect((await w.daemon.call<{ text: string }>('cloud-machines.log', { id, kind: 'resume' })).text).toContain('resumed')
}, 40_000)

it('never loses a lane that finished while nobody looked: the machine stays up until its lead has had a grace period to read it', async () => {
  const w = await world({ idleMs: 200, graceMs: 1_500 })
  const { id } = await w.create()
  const m = await w.until(id, (m) => m.shown === 'awake', 'awake')
  const box = [...w.fake.boxes.values()][0]!
  const machineId = box.labels[LABEL]!
  const lane = (state: 'working' | 'idle', activeAt: number) => testThread({ id: 'lane', title: 'Fix the dates', status: { state }, activeAt, parentAt: { machine: machineId, thread: 'lead-1' } })
  w.machines.show(m.link!, [lane('working', 1)])
  // The user's computer sleeps; the lane finishes; the Box sleeps by its idle timer; nobody reads anything.
  w.machines.show(m.link!, null)
  box.state = 'paused'
  await new Promise((r) => setTimeout(r, 600))
  expect(w.machines.links.get(m.link!)!.enabled).toBe(true)
  // The computer's back: Superego's reconnect wakes the Box, and the lane is seen finished. Not disabled before the grace.
  box.state = 'running'
  w.machines.show(m.link!, [lane('idle', 2)])
  await new Promise((r) => setTimeout(r, 700))
  expect(w.machines.links.get(m.link!)!.enabled).toBe(true)
  await expect(w.daemon.dispatch(ACTIONS.sleep, { id })).rejects.toThrow(/a lane there finished/)
  // Grace over: it sleeps.
  await w.until(id, (x) => x.shown === 'asleep', 'asleep after grace', 10_000)
  expect(w.machines.links.get(m.link!)!.enabled).toBe(false)
}, 30_000)

it('takes back keep-awake after a restart rather than starting a second, and starts another once one ended while work goes on', async () => {
  const w = await world()
  const { id } = await w.create()
  const m = await w.until(id, (m) => m.shown === 'awake', 'awake')
  const box = [...w.fake.boxes.values()][0]!
  await writeFile(join(box.home, 'threads.json'), JSON.stringify([{ id: 't1', status: { state: 'working' } }]))
  w.machines.show(m.link!, [working('t1')])
  const keepAwake = () => w.fake.commandsOf(box.id).filter((c) => c.argv[3] === 'keep-awake.sh')
  await w.daemon.until(() => keepAwake().length === 1, 'keep-awake')
  await w.daemon.restart()
  await w.daemon.until(() => Boolean(w.handle.engine?.started()), 'engine back')
  w.machines.show(m.link!, [working('t1')])
  await new Promise((r) => setTimeout(r, 500))
  expect(keepAwake()).toHaveLength(1)
  // It hit its limit (cancelled here) while the thread still works: started again.
  keepAwake()[0]!.child?.kill()
  await w.daemon.until(() => keepAwake().length === 2, 'started again', 10_000)
}, 30_000)

it('warns before a sleeping Box with unlanded work is deleted by the provider', async () => {
  const w = await world({ idleMs: 200 })
  const { id } = await w.create()
  const m = await w.until(id, (m) => m.shown === 'awake', 'awake')
  const box = [...w.fake.boxes.values()][0]!
  await git(join(box.home, 'dev', 'acme-app'), 'checkout', '-q', '-b', 'lane-work')
  await writeFile(join(box.home, 'dev', 'acme-app', 'new.txt'), 'x')
  await git(join(box.home, 'dev', 'acme-app'), 'add', '.')
  await git(join(box.home, 'dev', 'acme-app'), 'commit', '-qm', 'lane work')
  await git(join(box.home, 'dev', 'acme-app'), 'checkout', '-q', 'main')
  w.machines.show(m.link!, [idle('t1')])
  await w.until(id, (x) => x.shown === 'asleep', 'asleep', 10_000)
  box.expiresAt = new Date(Date.now() + 2 * 24 * 3600_000).toISOString()
  const warned = await w.until(id, (x) => x.warnings.some((s) => s.includes('deleted in 2 days')), 'warned')
  expect(warned.warnings.join()).toContain('1 unlanded branch')
  expect(warned.work?.branches).toEqual(['lane-work'])
}, 30_000)

it('rebuilds a template on a builder Box it deletes after, replacing only its own, and refuses a project that didn’t choose templates', async () => {
  const w = await world()
  await expect(w.daemon.dispatch(ACTIONS.rebuild, { project: w.project.id })).rejects.toThrow(/doesn’t save a template/)
  const { id } = await w.create({ saveTemplate: true })
  await w.until(id, (m) => m.shown === 'awake', 'awake')
  const before = new Map([...w.fake.snapshots.values()].map((s) => [s.name.startsWith('sgcm-base') ? 'base' : 'project', s.id]))
  const theirs = await w.fake.addSnapshot('theirs')
  expect(w.fake.snapshots.size).toBe(3)

  const project = await w.daemon.dispatch<{ id: string }>(ACTIONS.rebuild, { project: w.project.id })
  const building = await w.until(project.id, (m) => m.template === true, 'building')
  expect(building.size).toBe('small')
  await w.overview.until((o) => !o.machines.some((m) => m.id === project.id), 'builder gone', 20_000)
  expect(w.fake.boxes.size).toBe(1)
  expect(w.fake.snapshots.has(theirs)).toBe(true)
  expect(w.fake.snapshots.has(before.get('base')!)).toBe(true)
  expect(w.fake.snapshots.has(before.get('project')!)).toBe(false)
  expect(w.fake.snapshots.size).toBe(3)

  const base = await w.daemon.dispatch<{ id: string }>(ACTIONS.rebuild, {})
  await w.overview.until((o) => !o.machines.some((m) => m.id === base.id), 'base builder gone', 20_000)
  expect(w.fake.snapshots.has(theirs)).toBe(true)
  expect(w.fake.snapshots.has(before.get('base')!)).toBe(false)
  expect([...w.fake.snapshots.values()].filter((s) => s.name.startsWith('sgcm-base'))).toHaveLength(1)
  expect(w.fake.boxes.size).toBe(1)
}, 40_000)

it('says plainly that a template wasn’t saved when the account’s snapshots are all another’s', async () => {
  const w = await world()
  for (const name of ['theirs-1', 'theirs-2', 'theirs-3']) await w.fake.addSnapshot(name)
  const { id } = await w.create({ saveTemplate: true })
  const m = await w.until(id, (m) => m.shown === 'awake', 'awake')
  expect(m.warnings).toEqual([
    'Base template not saved: 3 snapshots are saved already, none of them one this would replace',
    'Project template not saved: 3 snapshots are saved already, none of them one this would replace',
  ])
  expect([...w.fake.snapshots.values()].map((s) => s.name)).toEqual(['theirs-1', 'theirs-2', 'theirs-3'])
}, 30_000)
