// cloud-machines, daemon half: Superego's side of engine.ts. Its settings (the provider's API key, a secret; the idle
// timer; where the user's Superego checkout is), a project setting (the environment its machines get, and whether
// its prepared disk is saved as a template), the user's actions (every one that spends money or deletes is the
// user's alone: `consent`), the list the window shows, and logs in its own folder.
//
// The API key is read from the secret store as it's needed and given only to the provider's client: never logged,
// never in a value, a log, an action's answer, a command or on a Box.
import { mkdir, readFile, rm, appendFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { bool, defineAction, defineDaemonExtension, obj, opt, RpcError, str, type DaemonApi, type Json, type PlaceQuery, type PlaceSpec } from 'superego'
import { cubicle, SIZES, type CubicleOptions } from './cubicle.ts'
import { createEngine, EMPTY, TIMING, type Engine, type Host, type Kept, type Timing } from './engine.ts'
import { git as realGit, headOf, pinHostKey, superegoFromCheckout, superegoRelease, type Git, type SuperegoSource } from './local.ts'
import type { Provider } from './provider.ts'
import { about, ACTIONS, KEY, KIND_ICON, METHODS, PROJECT_SETTING, PROVIDER_NAMES, VALUE, type Options, type Overview, type ProjectChoice } from './shared.ts'

export const NO_KEY = 'Add your Cubicle API key in Settings → Cloud machines (an org key with write scope, from cubicle.sh).'

/** Where its releases are: private, so with the user's git sign-in. */
export const SUPEREGO_URL = 'https://github.com/githubnext/superego.git'

/** The providers there are: how each is reached with the user's key for it, and where that's kept. */
const PROVIDERS: Record<string, { key: string; open(key: string, options: CloudOptions): Provider }> = {
  cubicle: { key: KEY.cubicle, open: (key, options) => cubicle(key, options.cubicle) },
}

export type CloudOptions = {
  /** Superego's repository (a test's own). */
  superegoUrl?: string
  cubicle?: CubicleOptions
  /** A provider of the test's own (the API key is still read, and handed to it). */
  provider?: (key: string) => Provider
  host?: Partial<Host>
  git?: Git
  /** The known_hosts the gateway's key is pinned in: the user's unless given (a test's own). */
  knownHosts?: string
  timing?: Partial<Timing>
  /** Told each place it offers (a test's way to ask it what the core would). */
  place?: (spec: PlaceSpec) => void
  /** Told the engine once it's made (a test's handle on it). */
  engine?: (engine: Engine) => void
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const expand = (path: string) => path === '~' ? homedir() : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path

export function cloudMachinesExtension(options: CloudOptions = {}) {
  return defineDaemonExtension({
    ...about,
    settings: [{
      id: 'cloud-machines', title: 'Cloud machines',
      settings: [
        { key: KEY.cubicle, title: 'Cubicle API key', description: 'An organization key with write scope.', type: { type: 'secret', placeholder: 'cbk_…' } },
        { key: KEY.idleMinutes, title: 'Sleep after', description: 'Minutes with nothing working.', type: { type: 'number', min: 1, max: 240, step: 1 }, default: 5 },
        { key: KEY.fromSource, title: 'Superego from source', description: 'From your checkout’s main branch, not the newest release.', type: { type: 'boolean' }, default: false },
        { key: KEY.superego, title: 'Superego checkout', description: 'For Superego from source.', type: { type: 'string', placeholder: '~/dev/superego' }, default: '~/dev/superego' },
      ],
    }],
    setup: (superego) => setup(superego, options),
  })
}

export default cloudMachinesExtension()

function setup(superego: DaemonApi, options: CloudOptions) {
  const value = superego.value<Json>(VALUE, { configured: false, machines: [], templates: [] } satisfies Overview)
  const g = options.git ?? realGit
  let configured = false
  let last: Omit<Overview, 'configured'> = { machines: [], templates: [] }
  const show = () => value.set({ configured, ...last } as unknown as Json)

  // Cubicle's key, from before each provider had its own: moved, never asked for again; read from there until it is.
  const moved = (async () => {
    if (await superego.secrets.get(KEY.cubicle) || !await superego.secrets.get(KEY.apiKey)) return
    await superego.secrets.move(KEY.apiKey, KEY.cubicle)
  })().catch((error) => superego.problem(`cloud-machines: Cubicle's API key is still kept under its old name: ${message(error)}`))
  async function keyOf(id: string) {
    await moved
    return await superego.secrets.get(PROVIDERS[id]!.key) ?? (id === 'cubicle' ? await superego.secrets.get(KEY.apiKey) : undefined)
  }

  async function provider(id: string): Promise<Provider> {
    if (!PROVIDERS[id]) throw new RpcError('not_found', `No provider ${id}`)
    const key = await keyOf(id)
    if (!key) throw new RpcError('no_key', NO_KEY)
    return options.provider ? options.provider(key) : PROVIDERS[id].open(key, options)
  }
  const refreshConfigured = async () => { configured = Boolean(await keyOf('cubicle')); show() }

  superego.projectSetting({
    key: PROJECT_SETTING, title: 'Cloud machines',
    description: 'The environment its cloud machines get, and whether the disk after .agents/setup is saved as a template.',
    schema: obj({ size: opt(str()), environment: opt(str()), saveTemplate: opt(bool()) }),
  })

  const file = superego.jsonFile<Json>('state.json', {
    empty: EMPTY as unknown as Json,
    check: (data) => Array.isArray((data as Kept)?.machines) && Array.isArray((data as Kept)?.templates) ? undefined : 'it has no list of machines',
    trouble: (words) => { if (words) superego.problem(`cloud-machines: its state file: ${words}`) },
  })

  const logDir = (id: string) => join(superego.dir, 'logs', id)
  const logPath = (id: string, kind: string) => join(logDir(id), `${kind.replace(/[^a-z-]/g, '')}.log`)

  const host: Host = {
    add: async (machine) => (await superego.machines.add(machine)).id,
    own: (owner, claim) => superego.machines.own(owner, { claim }),
    sleep: (link) => superego.machines.sleep(link),
    remove: (link) => superego.machines.remove(link),
    entries: () => superego.machines.list(),
    watch: (link, listener) => superego.machines.watchThreads(link, listener),
    call: (link, method, params) => superego.machines.call(link, method, params),
    lacking: () => superego.actions().some((a) => a.id === 'machine.wake') ? undefined : 'Update Superego: this one can’t run cloud machines',
    records: async () => await superego.dispatch('project.records', {}) as { id: string }[],
    gitUrl: (box, dir) => `${box.target}:${dir}`,
    ...options.host,
  }

  // One at a time: two machines made at once would clone it twice.
  let fetching: Promise<SuperegoSource> | undefined
  async function superegoSource(): Promise<SuperegoSource> {
    if (superego.settings.get<boolean>(KEY.fromSource)) {
      const dir = expand(superego.settings.get<string>(KEY.superego) || '~/dev/superego')
      return superegoFromCheckout(g, dir).catch(() => {
        throw new RpcError('no_superego', `No Superego checkout at ${dir}: set where yours is in Settings → Cloud machines, or turn Superego from source off`)
      })
    }
    fetching ??= superegoRelease(g, join(superego.dir, 'superego.git'), options.superegoUrl ?? SUPEREGO_URL).finally(() => { fetching = undefined })
    return fetching.catch((error) => {
      throw new RpcError('no_superego', `Couldn't get Superego's newest release: ${message(error)}`, { hint: 'It comes from GitHub with your own git sign-in: gh auth login, then gh auth setup-git.' })
    })
  }

  const engine = createEngine({
    provider, sizes: SIZES, extension: about.name, machineId: superego.machine.id, host, git: g,
    file: { read: async () => ({ ...EMPTY, ...(await file.read() as unknown as Kept) }), save: (kept) => file.save(kept as unknown as Json) },
    logs: {
      reset: async (id, kind) => { await mkdir(logDir(id), { recursive: true }); await writeFile(logPath(id, kind), '') },
      append: async (id, kind, text) => { await mkdir(logDir(id), { recursive: true }); await appendFile(logPath(id, kind), text) },
      read: (id, kind) => readFile(logPath(id, kind), 'utf8').catch(() => ''),
      drop: (id) => rm(logDir(id), { recursive: true, force: true }),
    },
    pinHostKey: (host, key) => pinHostKey(host, key, ...(options.knownHosts ? [options.knownHosts] : [])),
    idleSeconds: () => Math.max(60, Math.round((superego.settings.get<number>(KEY.idleMinutes) ?? 5) * 60)),
    superegoSource,
    project: async (id) => { try { return superego.projects.get(id) } catch { return undefined } },
    owned: () => offerPlaces(),
    publish: (overview) => { last = overview; show() },
    problem: (words) => superego.problem(`cloud-machines: ${words}`),
    timing: { ...TIMING, ...options.timing },
    signal: superego.signal,
  })
  options.engine?.(engine)
  void engine.start().catch((error) => superego.problem(`cloud-machines: couldn't start: ${message(error)}`))
  void refreshConfigured()
  superego.secrets.onChange(KEY.cubicle, () => { void refreshConfigured() })
  let idleMinutes = superego.settings.get<number>(KEY.idleMinutes)
  superego.settings.onChange(() => {
    const now = superego.settings.get<number>(KEY.idleMinutes)
    if (now === idleMinutes) return
    idleMinutes = now
    void engine.applyIdle().catch((error) => console.error(`cloud-machines: ${message(error)}`))
  })

  const choiceOf = (settings: Record<string, Json> | undefined) => (settings?.[PROJECT_SETTING] ?? {}) as ProjectChoice

  /** What a project's machines get, as last chosen for it. */
  async function chosen(project: string | undefined) {
    const choice = project ? choiceOf((await superego.projects.get(project)).settings) : {}
    return { size: choice.size ?? SIZES[0]!.id, environment: choice.environment ?? null, saveTemplate: Boolean(choice.saveTemplate) }
  }
  const committed = ({ cwd }: PlaceQuery) => g.run(cwd, ['rev-parse', '--quiet', '--verify', 'HEAD']).then(() => true, () => false)
  const offer = (spec: PlaceSpec) => { superego.place(spec); options.place?.(spec) }
  // A place each, listed once there's a key for it. Only once the core knows how the machines are run: a start taken up
  // after a restart waits for its place, and goes on as it comes.
  const offerPlaces = () => { for (const id of Object.keys(PROVIDERS)) offer({
    id: `${about.name}.${id}`, label: 'New cloud VM', kind: { icon: KIND_ICON, detail: PROVIDER_NAMES[id]!, noun: 'VM' },
    starting: 'Starting a cloud VM', failed: 'Couldn’t start a cloud VM',
    async offer(at) {
      if (!await keyOf(id)) return undefined
      return await committed(at) ? true : { unavailable: 'Needs a git repository with a commit' }
    },
    async describe({ cwd }) {
      const { branch, commit } = await headOf(g, cwd)
      const files = (await g.run(cwd, ['status', '--porcelain'])).split('\n').filter(Boolean).length
      const from = `${branch ?? commit.slice(0, 7)} as it is on this computer`
      return { note: files ? `${from} · ${files} uncommitted file${files === 1 ? ' stays' : 's stay'} here` : from }
    },
    prepare: async (start, job) => engine.prepare(id, start, await chosen(start.project), job),
    discard: (start) => engine.discard(id, start),
  }) }

  superego.method(METHODS.options, async (): Promise<Options> => {
    const projects = (await superego.projects.list()).map((p) => ({ id: p.id, name: p.name, ...choiceOf(p.settings) }))
    let environments: string[] = []
    let sizes = SIZES
    let problem: string | undefined
    try {
      const p = await provider('cubicle')
      const [envs, limits] = await Promise.all([p.environments(), p.limits()])
      environments = envs.map((e) => e.name)
      sizes = SIZES.filter((s) => limits.sizes.includes(s.id))
    } catch (error) {
      problem = message(error)
    }
    return { projects, sizes, environments, ...(problem ? { problem } : {}) }
  })

  superego.method(METHODS.log, async ({ id, kind }) => {
    const text = await readFile(logPath(id, kind), 'utf8').catch(() => '')
    return { text: text.length > 400_000 ? text.slice(-400_000) : text }
  }, { params: obj({ id: str(), kind: str() }) })

  superego.method(METHODS.work, async ({ id }) => engine.work(id) as unknown as Json, { params: obj({ id: str() }) })

  // Each spends money, runs code there, or deletes: the user's to do, never an agent's or an extension's.
  const act = (id: string, title: string, params: ReturnType<typeof obj>, run: (p: any) => Promise<unknown>) =>
    superego.action(defineAction({ id, title, params, consent: true, expose: ['ui', 'cli'], run: async (p) => (await run(p) ?? null) as Json }))

  act(ACTIONS.create, 'New cloud machine', obj({
    name: opt(str()), size: str(), project: opt(str()), environment: opt(str()), saveTemplate: opt(bool()),
  }), async ({ name, size, project, environment, saveTemplate }) => {
    if (project) {
      const p = await superego.projects.get(project)
      const choice: ProjectChoice = { ...choiceOf(p.settings), ...(environment !== undefined ? { environment: environment || undefined } : {}), ...(saveTemplate !== undefined ? { saveTemplate } : {}), size }
      await superego.projects.update(project, { settings: { [PROJECT_SETTING]: JSON.parse(JSON.stringify(choice)) as Json } })
    }
    return engine.create({ ...(name ? { name } : {}), size, ...(project ? { project } : {}), ...(environment ? { environment } : {}), saveTemplate: Boolean(saveTemplate) })
  })
  act(ACTIONS.retry, 'Retry a cloud machine', obj({ id: str() }), ({ id }) => engine.retry(id))
  act(ACTIONS.remove, 'Delete a cloud machine', obj({ id: str() }), ({ id }) => engine.remove(id))
  act(ACTIONS.removeLeft, 'Delete a Box left behind', obj({ box: str() }), ({ box }) => engine.removeLeft(box))
  act(ACTIONS.sleep, 'Put a cloud machine to sleep', obj({ id: str() }), ({ id }) => engine.sleep(id))
  act(ACTIONS.setup, 'Run .agents/setup again', obj({ id: str() }), ({ id }) => engine.rerunSetup(id))
  act(ACTIONS.forget, 'Delete a cloud template', obj({ snapshot: str() }), ({ snapshot }) => engine.forgetTemplate(snapshot))
  act(ACTIONS.rebuild, 'Rebuild a cloud template', obj({ project: opt(str()) }), async ({ project }) => {
    const choice = project ? choiceOf((await superego.projects.get(project)).settings) : {}
    return engine.rebuild(project, choice)
  })
}
