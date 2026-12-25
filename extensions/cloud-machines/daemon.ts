// cloud-machines, daemon half: Superego's side of engine.ts. Its settings (the provider's API key, a secret; the idle
// timer; where the user's Superego checkout is), a project setting (the environment its machines get, and whether
// its prepared disk is saved as a template), the user's actions (every one that spends money or deletes is the
// user's alone: `consent`), the list the window shows, and logs in its own folder.
//
// The API key is read from the secret store as it's needed and given only to the provider's client: never logged,
// never in a value, a log, an action's answer, a command or on a Box.
import { mkdir, readFile, rm, appendFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { bool, defineAction, defineDaemonExtension, obj, opt, RpcError, str, type DaemonApi, type JobHandle, type Json, type JsonSchema, type PlaceQuery, type PlaceSpec, type PlaceStart } from 'superego'
import { cubicle, SIZES, type CubicleOptions } from './cubicle.ts'
import { describe as skillsIn, type Copied } from './copies.ts'
import { createEngine, EMPTY, TIMING, type Engine, type Host, type Kept, type Timing } from './engine.ts'
import { createGitHubAccess, NO_GITHUB, type GitHubDeps, type KeptGitHub } from './github.ts'
import { git as realGit, headOf, pinHostKey, releaseHere, superegoFromCheckout, superegoRelease, type Git, type SuperegoSource } from './local.ts'
import type { Reported } from './models.ts'
import type { Provider } from './provider.ts'
import { about, ACTIONS, COPIES, GITHUB, KEY, KIND_ICON, METHODS, OLD_PROJECT_SETTING, PROJECT, PROVIDER_NAMES, VALUE, type CopyRow, type GitHubProject, type Options, type Overview } from './shared.ts'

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
  /** Called as its state is read (a test's way to have that fail). */
  reading?: () => void
  /** Where GitHub is, and how often it's asked (a test's own). */
  github?: Pick<GitHubDeps, 'hosts' | 'timing'>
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
        { key: KEY.cubicle, title: 'Cubicle', description: 'An organization’s API key, with write scope.', type: { type: 'secret', placeholder: 'cbk_…' } },
        { key: KEY.idleMinutes, title: 'Sleep when idle for', description: 'Minutes with nothing working.', type: { type: 'number', min: 1, max: 240, step: 1 }, default: 5 },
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

  // What's copied to a new machine: each off until the user turns it on. Drawn by the window half, which says what's there.
  const profilesHere = async () => (await superego.dispatch('profile.list', { cwd: homedir() }) as { scope: string; name: string; dir: string }[]).filter((p) => p.scope === 'user')
  const shown = (path: string) => path.startsWith(`${homedir()}/`) ? `~/${path.slice(homedir().length + 1)}` : path
  const agents = (name: string) => join(superego.agentsDir, name)
  const there = (path: string) => stat(path).then(() => true, () => false)
  superego.settings.register({
    id: COPIES, title: 'Copied to new cloud VMs', ui: COPIES, order: 71,
    settings: ([[KEY.copyInstructions, 'Global instructions'], [KEY.copySkills, 'Skills'], [KEY.copyProfiles, 'Profiles'], [KEY.copyLocal, 'This computer’s instructions']] as const)
      .map(([key, title]) => ({ key, title, type: { type: 'boolean' as const }, default: false, hidden: () => true })),
    dataReads: [KEY.copyInstructions, KEY.copySkills, KEY.copyProfiles, KEY.copyLocal],
    data: async (): Promise<Json> => {
      const [skills, profiles, global, local] = await Promise.all([skillsIn(agents('skills')), profilesHere().catch(() => []), there(agents('AGENTS.md')), there(agents('AGENTS.local.md'))])
      const none = (path: string) => `No ${shown(path)}`
      const rows: Omit<CopyRow, 'on'>[] = [
        { key: KEY.copyInstructions, title: 'Global instructions', detail: global ? shown(agents('AGENTS.md')) : none(agents('AGENTS.md')), ...(global ? {} : { missing: true }) },
        { key: KEY.copySkills, title: 'Skills', detail: skills.skills ? `${skills.skills} in ${shown(agents('skills'))}${skills.links ? `; ${skills.links} linked from elsewhere ${skills.links === 1 ? 'stays' : 'stay'} here` : ''}` : none(agents('skills')), ...(skills.skills ? {} : { missing: true }) },
        { key: KEY.copyProfiles, title: 'Profiles', detail: profiles.length ? profiles.map((p) => p.name).join(', ') : 'None of your own', ...(profiles.length ? {} : { missing: true }) },
        { key: KEY.copyLocal, title: 'This computer’s instructions', detail: local ? shown(agents('AGENTS.local.md')) : none(agents('AGENTS.local.md')), ...(local ? {} : { missing: true }) },
      ]
      return { rows: rows.map((r): CopyRow => ({ ...r, on: superego.settings.get<boolean>(r.key) === true })) } as unknown as Json
    },
  })
  async function copied(): Promise<Copied[]> {
    const on = (key: string) => superego.settings.get<boolean>(key)
    return [
      ...(on(KEY.copyInstructions) ? [{ id: 'instructions' as const, from: agents('AGENTS.md'), to: '.agents/AGENTS.md' }] : []),
      ...(on(KEY.copyLocal) ? [{ id: 'local' as const, from: agents('AGENTS.local.md'), to: '.agents/AGENTS.local.md' }] : []),
      ...(on(KEY.copySkills) ? [{ id: 'skills' as const, from: agents('skills'), to: '.agents/skills' }] : []),
      ...(on(KEY.copyProfiles) ? (await profilesHere()).map((p) => ({ id: 'profiles' as const, from: p.dir, to: `.superego/profiles/${p.name}` })) : []),
    ]
  }
  // The user's GitHub Apps, one an account, and which projects' VMs may use them. Their keys are this extension's to keep, in the secret store.
  const githubFile = superego.jsonFile<Json>('github.json', {
    empty: NO_GITHUB as unknown as Json,
    check: (data) => Array.isArray((data as unknown as KeptGitHub)?.projects) && Array.isArray((data as unknown as KeptGitHub).apps) ? undefined : 'it has no lists of Apps and projects',
    trouble: (words) => { if (words) superego.problem(`cloud-machines: its GitHub file: ${words}`) },
  })
  const githubValue = superego.value<Json>(GITHUB, { apps: [], projects: [] })
  superego.settings.register({
    id: GITHUB, title: 'GitHub access for cloud VMs', ui: GITHUB, order: 72, value: GITHUB,
    settings: [],
  })
  const declared = new Set<string>()
  /** Where an account's key is kept: a secret of its own, declared (never shown) as there's one to keep, or one kept is read. */
  const keyFor = (owner: string) => {
    const key = `${KEY.githubKey}.${owner}`
    if (!declared.has(owner)) {
      declared.add(owner)
      superego.settings.register({ id: `${GITHUB}.${owner}`, title: `GitHub App key, ${owner}`, settings: [{ key, title: `GitHub App key, ${owner}`, type: { type: 'secret' as const }, hidden: () => true }] })
    }
    return key
  }
  const github = createGitHubAccess({
    ...options.github,
    file: { read: async () => await githubFile.read() as unknown as KeptGitHub, save: (kept) => githubFile.save(kept as unknown as Json) },
    key: { get: (owner) => superego.secrets.get(keyFor(owner)), set: (owner, key) => superego.secrets.set(keyFor(owner), key) },
    project: async (id) => { try { return await superego.projects.get(id) } catch { return undefined } },
    projectOf: async (dir) => (await superego.projects.of(dir))?.id,
    origin: (dir) => g.run(dir, ['remote', 'get-url', 'origin']),
    publish: (view) => githubValue.set(view as unknown as Json),
    changed: () => engine.tellGitHub(),
  })

  const reports = superego.jsonFile<Json>('models.json', {
    empty: [], check: (data) => Array.isArray(data) ? undefined : 'it isn’t a list',
    trouble: (words) => { if (words) superego.problem(`cloud-machines: its models file: ${words}`) },
  })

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
  const refreshConfigured = async () => {
    configured = Boolean(await keyOf('cubicle'))
    show()
    await split
    if (configured) await environments().catch((error) => console.error(`cloud-machines: listing environments: ${message(error)}`))
  }
  /** The account's environments, their names; what Project settings offers from now. */
  async function environments() {
    const names = (await (await provider('cubicle')).environments()).map((e) => e.name)
    offerEnvironments(names)
    return names
  }

  const choices = (all: { value: string; title: string }[]) => ({ anyOf: all.map(({ value, title }) => ({ const: value, title })) }) as unknown as JsonSchema
  superego.projectSetting({ key: PROJECT.size, title: 'Cloud VM size', schema: choices(SIZES.map((s) => ({ value: s.id, title: s.label }))) })
  superego.projectSetting({ key: PROJECT.template, title: 'Cloud VM template', description: 'Save the whole disk after .agents/setup, secrets it wrote included, for the next VM to start from. In reach of anyone in your Cubicle organization.', schema: bool() })
  /** Its choices are the account's environments, as last listed. */
  const offerEnvironments = (names: string[]) => superego.projectSetting({
    key: PROJECT.environment, title: 'Cloud VM environment', description: 'Its variables, such as model keys, reach everything that runs there.',
    schema: choices([{ value: '', title: 'None' }, ...names.map((name) => ({ value: name, title: name }))]),
  })
  offerEnvironments([])
  // They were one setting: each project's is taken apart, once.
  const split = (async () => {
    const old = (await superego.projects.list()).filter((p) => p.settings[OLD_PROJECT_SETTING] !== undefined)
    if (!old.length) return
    const withdraw = superego.projectSetting({ key: OLD_PROJECT_SETTING, title: 'Cloud machines', schema: obj({}, { open: true }) })
    try {
      for (const p of old) {
        const { environment, saveTemplate } = p.settings[OLD_PROJECT_SETTING] as { environment?: string | null; saveTemplate?: boolean }
        if (environment) offerEnvironments([environment])
        await superego.projects.update(p.id, { settings: { [OLD_PROJECT_SETTING]: null, ...(environment ? { [PROJECT.environment]: environment } : {}), ...(saveTemplate ? { [PROJECT.template]: true } : {}) } })
      }
    } finally { withdraw() }
  })().catch((error) => superego.problem(`cloud-machines: what its projects' machines get wasn't moved to their Project settings: ${message(error)}`))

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
    refresh: (link) => superego.machines.refresh(link),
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
  /** The Superego a new machine will get, as far as it's known without asking anyone. */
  const superegoNow = () => (superego.settings.get<boolean>(KEY.fromSource)
    ? superegoFromCheckout(g, expand(superego.settings.get<string>(KEY.superego) || '~/dev/superego'))
    : releaseHere(g, join(superego.dir, 'superego.git'))).then((s) => s.commit, () => null)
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
    file: { read: async () => (options.reading?.(), { ...EMPTY, ...(await file.read() as unknown as Kept) }), save: (kept) => file.save(kept as unknown as Json) },
    logs: {
      reset: async (id, kind) => { await mkdir(logDir(id), { recursive: true }); await writeFile(logPath(id, kind), '') },
      append: async (id, kind, text) => { await mkdir(logDir(id), { recursive: true }); await appendFile(logPath(id, kind), text) },
      read: (id, kind) => readFile(logPath(id, kind), 'utf8').catch(() => ''),
      drop: (id) => rm(logDir(id), { recursive: true, force: true }),
    },
    pinHostKey: (host, key) => pinHostKey(host, key, ...(options.knownHosts ? [options.knownHosts] : [])),
    idleSeconds: () => Math.max(60, Math.round((superego.settings.get<number>(KEY.idleMinutes) ?? 5) * 60)),
    superegoSource,
    copied, scratch: join(superego.dir, 'tmp'),
    models: { read: async () => await reports.read() as unknown as Reported[], save: (all) => reports.save(all as unknown as Json) },
    project: async (id) => { try { return superego.projects.get(id) } catch { return undefined } },
    owned: () => offerPlaces(),
    github,
    publish: (overview) => { last = overview; show() },
    problem: (words) => superego.problem(`cloud-machines: ${words}`),
    timing: { ...TIMING, ...options.timing },
    signal: superego.signal,
  })
  options.engine?.(engine)
  void engine.start().catch((error) => superego.problem(`cloud-machines: couldn't start: ${message(error)}`))
  github.begin()
  void refreshConfigured()
  superego.secrets.onChange(KEY.cubicle, () => { void refreshConfigured() })
  let idleMinutes = superego.settings.get<number>(KEY.idleMinutes)
  superego.settings.onChange(() => {
    const now = superego.settings.get<number>(KEY.idleMinutes)
    if (now === idleMinutes) return
    idleMinutes = now
    void engine.applyIdle().catch((error) => console.error(`cloud-machines: ${message(error)}`))
  })

  const choiceOf = (settings: Record<string, Json> | undefined) => ({
    size: settings?.[PROJECT.size] as string | undefined, environment: settings?.[PROJECT.environment] as string | undefined, saveTemplate: settings?.[PROJECT.template] === true,
  })

  /** What a project's machines get, as last chosen for it; `environment` undefined: never. */
  async function chosen(project: string | undefined) {
    await split
    const { size = SIZES[0]!.id, environment, saveTemplate } = choiceOf(project ? (await superego.projects.get(project)).settings : undefined)
    return { size, environment, saveTemplate }
  }
  /**
   * The environment a project's VMs get, '' for none: as remembered for it; else the only one there is; else, of several,
   * `ask`: the likely one first, the last any VM got. One remembered that the account no longer has isn't.
   */
  async function environmentOf(remembered: string | undefined, ask: (names: string[]) => string | Promise<string>) {
    if (remembered === '') return ''
    const names = await environments()
    if (remembered && names.includes(remembered)) return remembered
    const last = engine.lastEnvironment('cubicle')
    const likely = [...names].sort((a, b) => Number(b === last) - Number(a === last))
    return likely.length > 1 ? ask(likely) : likely[0] ?? ''
  }
  /** Which of several, asked the first time a project's thread gets a VM, before anything's made. */
  async function askEnvironment(names: string[], job: JobHandle, project: string) {
    const answer = await job.ask({
      id: 'environment', title: `Which environment do ${project}’s VMs get?`, detail: 'Its variables, such as model keys, reach everything that runs there.',
      choices: [...names.map((name) => ({ id: `env:${name}`, label: name })), { id: 'none', label: 'None' }],
    })
    return answer.startsWith('env:') ? answer.slice(4) : ''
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
    async describe({ cwd, project }) {
      const { branch, commit } = await headOf(g, cwd)
      const files = (await g.run(cwd, ['status', '--porcelain'])).split('\n').filter(Boolean).length
      const from = `${branch ?? commit.slice(0, 7)} as it is on this computer`
      // Not known isn't in the way of anything: the models are there once it's up.
      const models = await (async () => {
        const environment = await environmentOf((await chosen(project)).environment, ([likely]) => likely!)
        return engine.models(id, environment || null, await superegoNow())
      })().catch((error) => { console.error(`cloud-machines: the models a new one will have: ${message(error)}`); return undefined })
      return { ...(models ? { models } : {}), note: files ? `${from} · ${files} uncommitted file${files === 1 ? ' stays' : 's stay'} here` : from }
    },
    async prepare(start, job) {
      const choice = await chosen(start.project)
      // Made already, it has the one it was made with.
      if (engine.knows(start.id)) return engine.prepare(id, start, { ...choice, environment: null }, job)
      const project = start.project ? await superego.projects.get(start.project) : undefined
      const environment = await environmentOf(choice.environment, (names) => askEnvironment(names, job, project?.name ?? 'this folder'))
      if (project && environment !== choice.environment) await superego.projects.update(project.id, { settings: { [PROJECT.environment]: environment } })
      return engine.prepare(id, start, { ...choice, environment }, job)
    },
    discard: (start) => engine.discard(id, start),
  }) }

  superego.method(METHODS.options, async (): Promise<Options> => {
    await split
    const projects = (await superego.projects.list()).map((p) => {
      const { size, environment, saveTemplate } = choiceOf(p.settings)
      return { id: p.id, name: p.name, saveTemplate, ...(size ? { size } : {}), ...(environment ? { environment } : {}) }
    })
    let names: string[] = []
    let sizes = SIZES
    let problem: string | undefined
    try {
      const p = await provider('cubicle')
      const [envs, limits] = await Promise.all([environments(), p.limits()])
      names = envs
      sizes = SIZES.filter((s) => limits.sizes.includes(s.id))
    } catch (error) {
      problem = message(error)
    }
    return { projects, sizes, environments: names, ...(problem ? { problem } : {}) }
  })

  superego.method(METHODS.log, async ({ id, kind }) => {
    const text = await readFile(logPath(id, kind), 'utf8').catch(() => '')
    return { text: text.length > 400_000 ? text.slice(-400_000) : text }
  }, { params: obj({ id: str(), kind: str() }) })

  superego.method(METHODS.github, async () => { await github.check(); return null })
  superego.method(METHODS.githubProject, async ({ id }) => await github.project(id) satisfies GitHubProject as unknown as Json, { params: obj({ id: str() }) })
  superego.method(METHODS.githubAccess, async ({ id }) => await engine.githubAccess(id) as unknown as Json, { params: obj({ id: str() }) })
  superego.method(METHODS.work, async ({ id }) => engine.work(id) as unknown as Json, { params: obj({ id: str() }) })

  // Each spends money, runs code there, deletes, or gives access: the user's to do, never an agent's or an extension's.
  const act = (id: string, title: string, params: ReturnType<typeof obj>, run: (p: any) => Promise<unknown>) =>
    superego.action(defineAction({ id, title, params, consent: true, expose: ['ui', 'cli'], run: async (p) => (await run(p) ?? null) as Json }))

  act(ACTIONS.create, 'New cloud machine', obj({
    name: opt(str()), size: str(), project: opt(str()), environment: opt(str()), saveTemplate: opt(bool()),
  }), async ({ name, size, project, environment, saveTemplate }) => {
    if (project) {
      if (environment) await environments()
      await superego.projects.update(project, { settings: { [PROJECT.size]: size, [PROJECT.environment]: environment ?? '', [PROJECT.template]: Boolean(saveTemplate) } })
    }
    return engine.create({ ...(name ? { name } : {}), size, ...(project ? { project } : {}), ...(environment ? { environment } : {}), saveTemplate: Boolean(saveTemplate) })
  })
  act(ACTIONS.retry, 'Retry a cloud machine', obj({ id: str() }), ({ id }) => engine.retry(id))
  act(ACTIONS.remove, 'Delete a cloud machine', obj({ id: str() }), ({ id }) => engine.remove(id))
  act(ACTIONS.removeLeft, 'Delete a Box left behind', obj({ box: str() }), ({ box }) => engine.removeLeft(box))
  act(ACTIONS.sleep, 'Put a cloud machine to sleep', obj({ id: str() }), ({ id }) => engine.sleep(id))
  act(ACTIONS.githubConnect, 'Connect GitHub for cloud VMs', obj({ organization: opt(str()), account: opt(str()) }), ({ organization, account }) => github.connect(organization, account))
  act(ACTIONS.githubCancel, 'Give up connecting GitHub', obj({}), async () => github.cancel())
  act(ACTIONS.githubDisconnect, 'Disconnect an account’s GitHub from cloud VMs', obj({ owner: str() }), ({ owner }) => github.disconnect(owner))
  act(ACTIONS.githubAllow, 'Give a project’s cloud VMs access to a repository on GitHub, or take it back', obj({ project: str(), repository: str(), on: bool() }), ({ project, repository, on }) => github.allow(project, repository, on))
  act(ACTIONS.githubOn, 'Give a cloud machine access to GitHub for another project, or take it back', obj({ id: str(), project: str(), repository: str(), on: bool() }), ({ id, project, repository, on }) => engine.githubOn(id, project, repository, on))
  act(ACTIONS.setup, 'Run .agents/setup again', obj({ id: str() }), ({ id }) => engine.rerunSetup(id))
  act(ACTIONS.update, 'Update Superego on a cloud machine', obj({ id: str() }), ({ id }) => engine.update(id))
  act(ACTIONS.forget, 'Delete a cloud template', obj({ snapshot: str() }), ({ snapshot }) => engine.forgetTemplate(snapshot))
  act(ACTIONS.rebuild, 'Rebuild a cloud template', obj({ project: opt(str()) }), async ({ project }) => {
    const { environment, saveTemplate } = await chosen(project)
    return engine.rebuild(project, { environment: environment || null, saveTemplate })
  })
  // The tokens there are, revoked: nothing knows them once this is gone.
  return () => github.close()
}
