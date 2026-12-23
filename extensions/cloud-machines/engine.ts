// The work, apart from Superego's API so tests can drive it: making a cloud machine step by step (each step resumable
// across a daemon restart and retried from where it failed), running a project's .agents/setup and .agents/resume,
// keeping a Box awake while its agents work and letting it sleep once nothing does, waking it, deleting it.
//
// Every call that changes a Box goes through `guarded`: it must carry this machine's label, so nothing here ever
// touches a Box it didn't make. A project's scripts run only through the provider's API on such a Box (and refuse on
// any other: guard.sh), never on this computer or a machine added by hand.
import { setTimeout as sleep } from 'node:timers/promises'
import { RpcError, type MachineEntry, type ThreadInfo, type WorktreeStatus } from 'superego'
import { ended, ProviderError, type Box, type Command, type Provider, type Size } from './provider.ts'
import { headOf, identityOf, originOf, push, scriptArgv, setupHashAt, type Git, type SuperegoSource } from './local.ts'
import { makeRoom, pick, sameFamily, type Template } from './templates.ts'
import {
  LABEL, RECORD_LABEL, STEP_WORDS, type Before, type MachineView, type Overview, type Shown, type Step, type StepLog, type Work,
} from './shared.ts'

/** Where Superego is installed on a Box: apart from every project's checkout (one called Superego too). */
export const SUPEREGO_DIR = '.superego-cloud/superego'

export const STEPS: Step[] = ['box', 'claim', 'tools', 'superego', 'base-template', 'checkout', 'setup', 'project-template', 'daemon', 'resume', 'discard']

export type Rec = {
  id: string
  name: string
  size: string
  environment?: string
  /** `machine`: one to work on; `template`: a builder Box, deleted once its template is saved (Rebuild). */
  purpose: 'machine' | 'template'
  project?: { id: string; name: string; slug: string; source: string }
  saveTemplate: boolean
  createdAt: number
  phase: 'creating' | 'ready' | 'failed' | 'deleting'
  next: number
  steps: StepLog[]
  attempt: number
  error?: string
  boxId?: string
  target?: string
  home?: string
  link?: string
  from?: { kind: 'image' | 'base' | 'project'; snapshot?: string; superego?: string; setupHash?: string | null; checkout?: string }
  /** The Superego commit wanted (the user's checkout as creation started) and the one installed. */
  superegoWanted?: string
  /** Where that commit is on this computer, and what it's called (`v0.21.0`). */
  superegoSource?: string
  superegoName?: string
  superego?: string
  checkout?: string
  branch?: string
  setupHash?: string | null
  setup?: { state: 'running' | 'ok' | 'failed'; at: number; code?: number | null; inCreation?: boolean }
  /** Long commands in flight, by step (and `keep-awake`, `rerun-setup`): followed again after a restart. */
  commands: Record<string, string>
  warnings: Record<string, string>
  asleep: boolean
  waking?: boolean
  lastBusyAt: number
  /** Lanes there (started from this machine) that finished, as first seen: the machine stays up a while after. */
  lanes: Record<string, Lane>
  /** When it last went to sleep: work read before then is what it had. */
  sleptAt?: number
  /** How the provider last said its Box stands. */
  boxState?: string
  /** How many times setup was run again on it: the next one's Idempotency-Key. */
  setupRuns?: number
  /** How many keep-awake commands ended: the next one's Idempotency-Key, so one asked for twice (a restart) is one. */
  keptAwake?: number
  cost: { seconds: number }
  work?: Work
  expiresAt?: number | null
  resumeCheckAt?: number
  told?: string[]
}

/**
 * A lane there (a thread another machine's lead started) that finished, as first seen: the machine stays up a while
 * after, for its lead to read it, and longer while its branch waits to be landed.
 */
export type Lane = { activeAt: number; seenAt: number; title?: string; branch?: string; unlanded?: boolean }

export type Kept = { version: 1; machines: Rec[]; templates: Template[] }
export const EMPTY: Kept = { version: 1, machines: [], templates: [] }

export type Host = {
  /** A machine reached with ssh at `target`, by the link id it's given. */
  add(target: string, label: string): Promise<string>
  update(link: string, enabled: boolean): Promise<void>
  remove(link: string): Promise<void>
  entry(link: string): MachineEntry | undefined
  watch(link: string, listener: (threads: ThreadInfo[] | null) => void): () => void
  call(link: string, method: string, params: unknown): Promise<unknown>
  /** This machine's projects as another machine joins them (`project.records`). */
  records(): Promise<{ id: string }[]>
  /** Where git pushes a folder of the Box (`dir`, from its home). */
  gitUrl(box: { target: string; home: string }, dir: string): string
}

export type Logs = {
  reset(id: string, kind: string): Promise<void>
  append(id: string, kind: string, text: string | Uint8Array): Promise<void>
  read(id: string, kind: string): Promise<string>
  drop(id: string): Promise<void>
}

export type Timing = {
  tickMs: number
  /** A finished lane holds its machine up this long after it was first seen finished, for its lead to read it. */
  graceMs: number
  connectMs: number
  pollMs: number
  quietSeconds: number
  keepAwakeEvery: number
  keepAwakeSeconds: number
  setupSeconds: number
  resumeWait: number
  /** Warned this long before the provider deletes a sleeping Box with unlanded work. */
  expiryWarnMs: number
  /** How long a finished lane's unlanded branch holds its machine up, for its lead to land it. */
  landingMs: number
  /** How long a snapshot may stay pending. */
  snapshotMs: number
  /** Nothing working this long, it sleeps: unset, the idle setting's minutes (a test's shorter). */
  idleMs?: number
}
export const TIMING: Timing = {
  tickMs: 30_000, graceMs: 10 * 60_000, connectMs: 3 * 60_000, pollMs: 1_000, quietSeconds: 90, keepAwakeEvery: 15,
  keepAwakeSeconds: 12 * 3600, setupSeconds: 20 * 60, resumeWait: 10, expiryWarnMs: 3 * 24 * 3600_000,
  landingMs: 2 * 3600_000, snapshotMs: 30 * 60_000,
}

export type Deps = {
  provider(): Promise<Provider>
  sizes: Size[]
  /** This daemon's id: every Box it makes is labelled with it. */
  machineId: string
  host: Host
  git: Git
  file: { read(): Promise<Kept>; save(kept: Kept): Promise<void> }
  logs: Logs
  idleSeconds(): number
  /** `host`'s ssh key put in the user's known_hosts; a different one there already is refused, never replaced. */
  pinHostKey(host: string, publicKey: string): Promise<void>
  /** What a Box's Superego is pushed from: the newest release, or the user's checkout (a setting). */
  superegoSource(): Promise<SuperegoSource>
  project(id: string): Promise<{ id: string; name: string; paths: string[] } | undefined>
  publish(overview: Omit<Overview, 'configured'>): void
  problem(message: string): void
  timing: Timing
  signal: AbortSignal
}

export type NewMachine = { name?: string; size: string; project?: string; environment?: string | null; saveTemplate?: boolean }

const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/** A provider's refusal as the user reads it: what to do about it, where there's something to do. */
export function plain(error: unknown): string {
  if (error instanceof ProviderError) {
    if (error.code === 'capacity') return 'Cubicle has no room for it right now: Retry in a few minutes'
    if (error.code === 'billing_required') return 'Cubicle needs a payment method or credit (its Dashboard → Billing)'
    if (error.code === 'quota_exceeded' || error.code === 'plan_required') return `Over Cubicle's plan limits: ${error.message}`
  }
  return message(error)
}
const random = () => Math.random().toString(36).slice(2, 6)
export const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project'
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/

/** A thread that holds its machine up: working, or waiting on the user. */
const busy = (t: ThreadInfo) => t.status.state === 'working' || t.status.state === 'blocked'

/**
 * The provider as this extension may use it: a Box must carry this machine's label before anything changes it or runs
 * in it; a new one is made with it; a snapshot is deleted only if it's one of this extension's templates.
 */
export function guarded(provider: Provider, machineId: string, ownsSnapshot: (id: string) => boolean): Provider {
  const own = async (id: string) => {
    const box = await provider.get(id)
    if (!box) throw new ProviderError(`${provider.name}: no Box ${id}`, 404, 'not_found')
    if (box.labels[LABEL] !== machineId) throw new RpcError('not_ours', `${box.name} isn't a Box this machine's cloud-machines made: left alone`)
    return box
  }
  const guard = <A extends unknown[], R>(f: (id: string, ...rest: A) => Promise<R>) => async (id: string, ...rest: A) => { await own(id); return f(id, ...rest) }
  return {
    ...provider,
    sizes: () => provider.sizes(),
    limits: () => provider.limits(),
    hostKey: () => provider.hostKey(),
    running: guard(provider.running.bind(provider)),
    environments: () => provider.environments(),
    get: (id) => provider.get(id),
    list: (labels) => provider.list({ ...labels, [LABEL]: machineId }),
    command: guard(provider.command.bind(provider)),
    output: (id, command, offset, signal) => provider.output(id, command, offset, signal),
    snapshotGet: (id) => provider.snapshotGet(id),
    snapshots: () => provider.snapshots(),
    async create(box) {
      if (box.labels[LABEL] !== machineId) throw new Error('cloud-machines: a Box is made with its label')
      return provider.create(box)
    },
    start: guard(provider.start.bind(provider)),
    pause: guard(provider.pause.bind(provider)),
    remove: async (id) => {
      const box = await provider.get(id)
      if (!box) return
      if (box.labels[LABEL] !== machineId) throw new RpcError('not_ours', `${box.name} isn't a Box this machine's cloud-machines made: left alone`)
      return provider.remove(id)
    },
    setIdle: guard(provider.setIdle.bind(provider)),
    exec: guard(provider.exec.bind(provider)),
    run: guard(provider.run.bind(provider)),
    cancel: guard(provider.cancel.bind(provider)),
    snapshot: guard(provider.snapshot.bind(provider)),
    async snapshotRemove(id) {
      if (!ownsSnapshot(id)) throw new RpcError('not_ours', `Snapshot ${id} isn't one of cloud-machines' templates: left alone`)
      return provider.snapshotRemove(id)
    },
  }
}

export function createEngine(deps: Deps) {
  const t = deps.timing
  let kept: Kept = structuredClone(EMPTY)
  let started = false
  const locks = new Map<string, Promise<unknown>>()
  const controllers = new Map<string, AbortController>()
  const watches = new Map<string, () => void>()
  /** What each machine's threads were when last heard, and whether it's reachable now. */
  const seen = new Map<string, { threads: ThreadInfo[] | null; reachable: boolean; at: number }>()
  const starting = new Set<string>()
  let lastTick = Date.now()
  let problem: string | undefined
  const laneLooks = new Map<string, number>()

  const provider = async () => guarded(await deps.provider(), deps.machineId, (id) => kept.templates.some((x) => x.snapshot === id))
  const find = (id: string) => kept.machines.find((m) => m.id === id)
  const must = (id: string) => {
    const rec = find(id)
    if (!rec) throw new RpcError('not_found', `No cloud machine ${id}`)
    return rec
  }

  let publishing = false
  function publish() {
    if (publishing) return
    publishing = true
    queueMicrotask(() => { publishing = false; deps.publish(overview()) })
  }
  async function save() {
    publish()
    await deps.file.save(kept)
  }
  async function change(id: string, edit: (rec: Rec) => void) {
    const rec = find(id)
    if (!rec) return
    edit(rec)
    await save()
  }

  /** One thing at a time per machine: creating, setup, waking, sleeping, deleting. */
  function exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
    const before = locks.get(id) ?? Promise.resolve()
    const now = before.catch(() => {}).then(work)
    locks.set(id, now.catch(() => {}))
    return now
  }

  function log(rec: Rec, kind: string, text: string) {
    return deps.logs.append(rec.id, kind, text.endsWith('\n') ? text : `${text}\n`).catch((error) => console.error(`cloud-machines: log: ${message(error)}`))
  }

  // ---------------------------------------------------------------- commands on the Box

  async function exec(rec: Rec, argv: string[], options: { env?: Record<string, string>; timeoutSeconds?: number; log?: string } = {}) {
    const p = await provider()
    const ran = await p.exec(rec.boxId!, argv, { timeoutSeconds: options.timeoutSeconds ?? 60, ...(options.env ? { env: options.env } : {}) })
    if (options.log) await log(rec, options.log, ran.stdout)
    if (ran.state !== 'complete') throw new Error(`${argv[3] ?? argv[0]} ${ran.state}${ran.failure ? `: ${ran.failure}` : ''}`)
    if (ran.exitCode !== 0) throw new Error(`${argv[3] ?? argv[0]} exited ${ran.exitCode}: ${ran.stdout.trim().split('\n').slice(-3).join(' ')}`)
    return ran
  }

  /** A long command: started once (its id kept, so a restart follows the same one), its output to `kind`'s log. */
  async function long(rec: Rec, slot: string, argv: string[], options: { timeoutSeconds: number; env?: Record<string, string>; kind: string; signal: AbortSignal }): Promise<Command> {
    const p = await provider()
    const box = rec.boxId!
    let id = rec.commands[slot]
    if (id && !await p.command(box, id).catch(() => null)) id = undefined
    if (!id) {
      const c = await p.run(box, argv, { timeoutSeconds: options.timeoutSeconds, ...(options.env ? { env: options.env } : {}), key: `${rec.id}-${slot}-${rec.attempt}` })
      id = c.id
      const started = id
      await change(rec.id, (r) => { r.commands[slot] = started })
    }
    // Read whole from the start: the provider keeps a command's output, so a restart's log is never half.
    await deps.logs.reset(rec.id, options.kind)
    let offset = 0
    for (;;) {
      options.signal.throwIfAborted()
      try {
        for await (const chunk of p.output(box, id, offset, options.signal)) {
          offset += chunk.byteLength
          await deps.logs.append(rec.id, options.kind, chunk)
        }
      } catch (error) {
        if (options.signal.aborted) throw error
        console.error(`cloud-machines: following ${slot} on ${rec.name}: ${message(error)}`)
        await sleep(t.pollMs * 2, undefined, { signal: options.signal })
      }
      const c = await p.command(box, id)
      if (ended(c.state)) {
        await change(rec.id, (r) => { delete r.commands[slot] })
        return c
      }
      await sleep(t.pollMs, undefined, { signal: options.signal })
    }
  }

  /** How a step's command ended badly; the step's name goes before it. */
  const failedCommand = (c: Command) =>
    new Error(`${c.state === 'complete' ? `exited ${c.exitCode}` : c.state}${c.failure ? `: ${c.failure}` : ''}; its log says why`)

  async function waitSnapshot(p: Provider, id: string, signal: AbortSignal) {
    const deadline = Date.now() + t.snapshotMs
    for (;;) {
      if (Date.now() > deadline) throw new Error(`the snapshot was still pending after ${Math.round(t.snapshotMs / 60_000)} minutes`)
      const s = await p.snapshotGet(id)
      if (!s) throw new Error('the snapshot is gone')
      if (s.state === 'complete') return s
      if (s.state === 'failed') throw new Error(`the snapshot failed${s.failure ? `: ${s.failure}` : ''}`)
      await sleep(t.pollMs * 2, undefined, { signal })
    }
  }

  // ---------------------------------------------------------------- making one

  const dirOf = (rec: Rec) => `dev/${rec.project!.slug}`

  /** Why a step doesn't run for this machine (said in its list), or nothing: it runs. */
  function skipOf(rec: Rec, step: Step): string | undefined {
    const from = rec.from
    switch (step) {
      case 'tools': return from?.kind === 'image' ? undefined : 'in the template'
      case 'superego': return from && from.kind !== 'image' && from.superego === rec.superegoWanted ? 'in the template' : undefined
      case 'base-template': {
        if (rec.purpose === 'template' && !rec.project) return undefined
        if (from?.kind === 'project') return 'not from a clean Box'
        if (from?.kind === 'base' && from.superego === rec.superegoWanted) return 'current'
        const current = kept.templates.find((x) => x.kind === 'base' && x.superego === rec.superegoWanted && sizeFits(x.size, rec.size))
        return current ? 'current' : undefined
      }
      case 'checkout': return rec.project ? undefined : 'no project'
      case 'setup': {
        if (!rec.project) return 'no project'
        if (rec.setupHash === null) return 'no .agents/setup'
        if (from?.kind === 'project' && from.setupHash === rec.setupHash && from.checkout === rec.checkout) return 'the template is current'
        return undefined
      }
      case 'project-template':
        if (!rec.project || !rec.saveTemplate) return rec.project ? 'not saved for this project' : 'no project'
        if (!rec.setup?.inCreation || rec.setup.state !== 'ok') return 'setup didn’t run here'
        return undefined
      case 'daemon': return rec.purpose === 'machine' ? undefined : 'a builder'
      case 'resume': return rec.purpose === 'machine' && rec.project ? undefined : rec.project ? 'a builder' : 'no project'
      case 'discard': return rec.purpose === 'template' ? undefined : 'kept'
      default: return undefined
    }
  }
  const sizeFits = (template: string, size: string) => ['small', 'default', 'large', 'xlarge'].indexOf(template) <= ['small', 'default', 'large', 'xlarge'].indexOf(size)

  const steps: Record<Step, (rec: Rec, signal: AbortSignal) => Promise<string | void>> = {
    async box(rec) {
      const p = await provider()
      // Its Box, if one was made already (recorded, or made by a request whose answer never came back: a restart,
      // a timeout): taken up again, never a second one.
      let found = rec.boxId ? await p.get(rec.boxId) : null
      if (!found) found = (await p.list({ [RECORD_LABEL]: rec.id }))[0] ?? null
      let note: string | undefined
      if (!found) {
        const template = rec.purpose === 'template'
          ? rec.project ? pick(kept.templates.filter((x) => x.kind === 'base'), { superego: rec.superegoWanted!, size: rec.size }) : undefined
          : pick(kept.templates, { ...(rec.project ? { project: rec.project.id } : {}), superego: rec.superegoWanted!, size: rec.size })
        const from: Rec['from'] = template
          ? { kind: template.kind, snapshot: template.snapshot, superego: template.superego, ...(template.kind === 'project' ? { setupHash: template.setupHash ?? null, ...(template.checkout ? { checkout: template.checkout } : {}) } : {}) }
          : { kind: 'image' }
        await change(rec.id, (r) => { r.from = from })
        try {
          found = await p.create({
            name: rec.name, size: rec.size, labels: { [LABEL]: deps.machineId, [RECORD_LABEL]: rec.id },
            ...(rec.environment ? { environment: rec.environment } : {}),
            ...(template ? { template: template.snapshot } : {}),
            idleSeconds: deps.idleSeconds(), key: `${rec.id}-box-${rec.attempt}`,
          })
        } catch (error) {
          // A template that's gone (deleted elsewhere) is forgotten, so a retry starts from the next best; only once
          // the provider says the snapshot itself is gone (a 404 can be the environment's).
          if (template && error instanceof ProviderError && (error.status === 404 || error.reason === 'snapshot_not_complete')) {
            if (!await p.snapshotGet(template.snapshot).catch(() => 'unknown')) {
              kept.templates = kept.templates.filter((x) => x.snapshot !== template.snapshot)
              await save()
            }
          }
          throw error
        }
        note = template ? `from the ${template.kind === 'base' ? 'base' : 'project'} template` : 'from the plain image'
      }
      const made = found
      await change(rec.id, (r) => { r.boxId = made.id; r.target = made.sshTarget ?? r.target; r.home = made.home })
      const running = made.state === 'running' ? made : made.state === 'asleep' || made.state === 'failed' ? await p.start(made.id) : await p.running(made.id)
      await change(rec.id, (r) => { r.target = running.sshTarget ?? r.target; r.home = running.home })
      if (!running.sshTarget) throw new Error(`${p.name} gave the Box no ssh address`)
      await pinHostKey(p, running.sshTarget)
      return note
    },
    async claim(rec) {
      await exec(rec, scriptArgv('claim.sh', rec.boxId!), { log: 'create' })
    },
    async tools(rec, signal) {
      const c = await long(rec, 'tools', scriptArgv('install-base.sh'), { timeoutSeconds: 30 * 60, kind: 'tools', signal })
      if (c.state !== 'complete' || c.exitCode !== 0) throw failedCommand(c)
    },
    async superego(rec, signal) {
      const commit = rec.superegoWanted!
      await push(deps.git, rec.superegoSource!, deps.host.gitUrl(box(rec), SUPEREGO_DIR), commit, 'main')
      const c = await long(rec, 'superego', scriptArgv('install-superego.sh'), { timeoutSeconds: 30 * 60, kind: 'superego', signal })
      if (c.state !== 'complete' || c.exitCode !== 0) throw failedCommand(c)
      await change(rec.id, (r) => { r.superego = commit })
      return rec.superegoName
    },
    async 'base-template'(rec, signal) {
      const said = await saveTemplate(rec, { kind: 'base', superego: rec.superegoWanted!, size: rec.size }, signal)
      return rec.purpose === 'template' && !rec.project ? builderSaves(rec, said) : said
    },
    async checkout(rec) {
      const p = rec.project!
      const [{ commit, branch }, origin, who] = await Promise.all([headOf(deps.git, p.source), originOf(deps.git, p.source), identityOf(deps.git, p.source)])
      const setupHash = await setupHashAt(deps.git, p.source, commit)
      await exec(rec, scriptArgv('checkout.sh', dirOf(rec), branch, origin, who.name, who.email), { log: 'create' })
      await push(deps.git, p.source, deps.host.gitUrl(box(rec), dirOf(rec)), commit, branch)
      await change(rec.id, (r) => { r.checkout = commit; r.branch = branch; r.setupHash = setupHash })
      return `${branch} at ${commit.slice(0, 7)}`
    },
    async setup(rec, signal) {
      const ok = await runSetup(rec, signal, true)
      if (rec.purpose === 'template' && !ok) throw new Error('.agents/setup failed: no template saved (its log says why)')
      if (!ok) return 'failed: the machine is usable, its setup log says why'
    },
    async 'project-template'(rec, signal) {
      return builderSaves(rec, await saveTemplate(rec, {
        kind: 'project', project: rec.project!.id, setupHash: rec.setupHash ?? null, superego: rec.superego ?? rec.superegoWanted!,
        ...(rec.checkout ? { checkout: rec.checkout } : {}), size: rec.size,
      }, signal))
    },
    async daemon(rec, signal) {
      await exec(rec, scriptArgv('activate.sh'), { log: 'create', timeoutSeconds: 60 })
      let link = rec.link && deps.host.entry(rec.link) ? rec.link : undefined
      // Taken up again after a failure, which disabled it: enabled again.
      if (link && deps.host.entry(link)?.state === 'disabled') await deps.host.update(link, true)
      if (!link) {
        link = await deps.host.add(rec.target!, rec.name)
        const made = link
        await change(rec.id, (r) => { r.link = made; r.asleep = false })
      }
      await connected(link, signal)
      if (rec.project) {
        const record = (await deps.host.records()).find((r) => r.id === rec.project!.id)
        if (!record) throw new Error(`${rec.project.name} isn't a project here any more`)
        await deps.host.call(link, 'project.join', { project: record, path: `${rec.home}/${dirOf(rec)}` })
      }
      await signedIn(find(rec.id)!)
    },
    async resume(rec) {
      await resume(rec)
    },
    async discard(rec) {
      const p = await provider()
      if (rec.boxId) await p.remove(rec.boxId)
    },
  }

  const box = (rec: Rec) => ({ target: rec.target!, home: rec.home! })

  /** A Rebuild is for its template: one it couldn't save fails it, said on its row, rather than ending quietly. */
  function builderSaves(rec: Rec, said: string) {
    if (rec.purpose === 'template' && said !== 'saved') throw new Error(`the template wasn't saved: ${said.replace(/^not saved: /, '')}`)
    return said
  }

  /** The gateway's key, pinned before anything connects; a different one already there stops it. */
  async function pinHostKey(p: Provider, target: string) {
    const gateway = await p.hostKey()
    const host = target.slice(target.indexOf('@') + 1)
    if (!gateway || gateway.host !== host) throw new Error(`${p.name} didn't say ${host}'s ssh host key, so it can't be pinned before connecting`)
    await deps.pinHostKey(host, gateway.publicKey)
  }

  /** Whether a model can run there: a fresh machine has no sign-in of its own. Said on its row when not. */
  async function signedIn(rec: Rec) {
    if (!rec.link) return
    const catalog = await deps.host.call(rec.link, 'agent.models', {}).catch(() => undefined) as { models?: unknown[] } | undefined
    if (!catalog) return
    await change(rec.id, (r) => {
      if (catalog.models?.length) delete r.warnings.signin
      else r.warnings.signin = `No model signed in there: open Settings → Models & Providers with ${r.name} selected`
    })
  }

  async function connected(link: string, signal: AbortSignal) {
    const deadline = Date.now() + t.connectMs
    for (;;) {
      const entry = deps.host.entry(link)
      if (entry?.state === 'connected') return entry
      if (Date.now() > deadline) throw new Error(`Superego there didn't answer in ${Math.round(t.connectMs / 1000)}s${entry?.error ? `: ${entry.error}` : ''}`)
      await sleep(t.pollMs, undefined, { signal })
    }
  }

  async function saveTemplate(rec: Rec, next: Omit<Template, 'snapshot' | 'createdAt'>, signal: AbortSignal): Promise<string> {
    const p = await provider()
    const label = next.kind === 'base' ? 'Base template' : 'Project template'
    try {
      await exec(rec, scriptArgv('clean.sh'), { log: 'create' })
      const room = await makeRoom(p, kept.templates, next)
      kept.templates = room.templates
      await save()
      if (!room.room) {
        await change(rec.id, (r) => { r.warnings[`template-${next.kind}`] = `${label} not saved: ${room.why}` })
        return `not saved: ${room.why}`
      }
      const name = next.kind === 'base' ? `sgcm-base-${next.superego.slice(0, 7)}` : `sgcm-${slugOf(rec.project!.slug)}-${(next.setupHash ?? 'none').slice(0, 8)}`
      const snap = await p.snapshot(rec.boxId!, name.slice(0, 63), `${rec.id}-${next.kind}-template-${rec.attempt}`)
      // Kept as ours from the moment it exists, so it's never left uncounted.
      kept.templates.push({ ...next, snapshot: snap.id, createdAt: Date.now() })
      await save()
      await waitSnapshot(p, snap.id, signal)
      // It replaces its family's older ones.
      for (const old of kept.templates.filter((x) => x.snapshot !== snap.id && sameFamily(x, next))) {
        await p.snapshotRemove(old.snapshot).catch((error) => console.error(`cloud-machines: deleting an old template: ${message(error)}`))
        kept.templates = kept.templates.filter((x) => x.snapshot !== old.snapshot)
      }
      await change(rec.id, (r) => { delete r.warnings[`template-${next.kind}`] })
      return 'saved'
    } catch (error) {
      if (signal.aborted) throw error
      // A template is an optimisation: the machine goes on without one, saying so.
      console.error(`cloud-machines: ${label.toLowerCase()} for ${rec.name}: ${message(error)}`)
      await change(rec.id, (r) => { r.warnings[`template-${next.kind}`] = `${label} not saved: ${message(error)}` })
      return `not saved: ${message(error)}`
    }
  }

  /** A project's .agents/setup on its Box: true once it succeeded. A failure leaves the machine usable, said so. */
  async function runSetup(rec: Rec, signal: AbortSignal, inCreation: boolean) {
    const slot = inCreation ? 'setup' : `rerun-setup-${rec.setupRuns ?? 0}`
    await change(rec.id, (r) => { r.setup = { state: 'running', at: Date.now(), inCreation } })
    const c = await long(rec, slot, scriptArgv('setup.sh', dirOf(rec), String(t.setupSeconds)), {
      timeoutSeconds: t.setupSeconds + 120, env: { SUPEREGO_CLOUD_BOX: rec.boxId! }, kind: 'setup', signal,
    })
    const ok = c.state === 'complete' && c.exitCode === 0
    await change(rec.id, (r) => {
      if (!inCreation) r.setupRuns = (r.setupRuns ?? 0) + 1
      r.setup = { state: ok ? 'ok' : 'failed', at: Date.now(), code: c.exitCode, inCreation }
      if (ok) delete r.warnings.setup
      else r.warnings.setup = c.exitCode === 97 ? 'Setup refused: not a Box cloud-machines claimed' : `.agents/setup ${c.state === 'complete' ? `exited ${c.exitCode}` : c.state}`
    })
    return ok
  }

  async function resume(rec: Rec) {
    if (!rec.project || !rec.boxId) return
    try {
      const ran = await exec(rec, scriptArgv('resume.sh', dirOf(rec), String(t.resumeWait)), { env: { SUPEREGO_CLOUD_BOX: rec.boxId }, timeoutSeconds: t.resumeWait + 20 })
      await heardResume(rec, ran.stdout)
    } catch (error) {
      await change(rec.id, (r) => { r.warnings.resume = `.agents/resume didn't run: ${message(error)}` })
    }
  }

  async function heardResume(rec: Rec, out: string) {
    const [first = '', ...rest] = out.split('\n')
    await deps.logs.reset(rec.id, 'resume')
    await log(rec, 'resume', rest.join('\n'))
    await change(rec.id, (r) => {
      delete r.resumeCheckAt
      if (first.startsWith('exit ') && first !== 'exit 0') r.warnings.resume = `.agents/resume ${first.replace('exit', 'exited')}`
      else delete r.warnings.resume
      if (first === 'running') r.resumeCheckAt = Date.now() + 60_000
    })
  }

  async function pipeline(id: string) {
    const controller = new AbortController()
    controllers.set(id, controller)
    const signal = AbortSignal.any([controller.signal, deps.signal])
    try {
      // Taken up again (a retry, a restart): its Box was paused after a failure, or slept meanwhile.
      const resumed = find(id)
      if (resumed?.boxId && resumed.next > 0 && resumed.phase === 'creating' && STEPS[resumed.next] !== 'discard') {
        try {
          const p = await provider()
          const b = await p.get(resumed.boxId)
          if (b && b.state !== 'running') await p.start(resumed.boxId)
        } catch (error) {
          await fail(id, STEPS[resumed.next]!, error)
          return
        }
      }
      for (;;) {
        const rec = find(id)
        if (!rec || rec.phase !== 'creating' || signal.aborted) return
        const step = STEPS[rec.next]
        if (!step) {
          if (rec.purpose === 'template') {
            kept.machines = kept.machines.filter((m) => m.id !== id)
            await deps.logs.drop(id)
            await save()
            return
          }
          rec.phase = 'ready'
          rec.lastBusyAt = Date.now()
          delete rec.error
          watch(rec)
          await save()
          return
        }
        const skipped = skipOf(rec, step)
        if (skipped) {
          await change(id, (r) => { r.steps = [...r.steps.filter((s) => s.step !== step), { step, state: 'skipped', at: Date.now(), note: skipped }]; r.next++ })
          continue
        }
        await change(id, (r) => { r.steps = [...r.steps.filter((s) => s.step !== step), { step, state: 'running', at: Date.now() }] })
        await log(rec, 'create', `==> ${STEP_WORDS[step]}`)
        try {
          const note = await steps[step](rec, signal)
          await change(id, (r) => {
            r.steps = [...r.steps.filter((s) => s.step !== step), { step, state: 'done', at: Date.now(), ...(note ? { note } : {}) }]
            r.next++
          })
        } catch (error) {
          if (signal.aborted) return
          await fail(id, step, error)
          return
        }
      }
    } finally {
      if (controllers.get(id) === controller) controllers.delete(id)
    }
  }

  /** Its machine disabled (so Superego's reconnect leaves the Box asleep), a failure to do so said on it. */
  async function quiet(rec: Rec) {
    if (!rec.link || deps.host.entry(rec.link)?.state === 'disabled') return
    try {
      await deps.host.update(rec.link, false)
    } catch (error) {
      console.error(`cloud-machines: disabling ${rec.name}: ${message(error)}`)
      await change(rec.id, (r) => { r.warnings.billing = `Couldn't disable it in Superego, which may keep waking its Box: ${message(error)}` })
    }
  }

  /** A step failed: said, the Box paused so it bills nothing while the user picks Retry or Delete. */
  async function fail(id: string, step: Step, error: unknown) {
    const why = plain(error)
    console.error(`cloud-machines: ${STEP_WORDS[step].toLowerCase()} failed: ${why}`)
    const rec = find(id)
    if (rec) await log(rec, 'create', `!! ${STEP_WORDS[step]} failed: ${why}`)
    // Added already: disabled before the Box is paused, or Superego's reconnect would start it again.
    if (rec?.link) await quiet(rec)
    if (rec?.boxId) {
      try {
        const p = await provider()
        const b = await p.get(rec.boxId)
        if (b?.state === 'running') await p.pause(rec.boxId)
      } catch (pauseError) {
        console.error(`cloud-machines: pausing ${rec.name} after a failure: ${message(pauseError)}`)
        await change(id, (r) => { r.warnings.billing = `Couldn't pause it after the failure: ${message(pauseError)}` })
      }
    }
    await change(id, (r) => {
      r.phase = 'failed'
      r.error = `${STEP_WORDS[step]} failed: ${why}`
      r.steps = [...r.steps.filter((s) => s.step !== step), { step, state: 'failed', at: Date.now(), note: why }]
    })
  }

  // ---------------------------------------------------------------- awake and asleep

  function watch(rec: Rec) {
    if (!rec.link || watches.has(rec.id) || rec.purpose !== 'machine') return
    watches.set(rec.id, deps.host.watch(rec.link, (threads) => {
      heard(rec.id, threads).catch((error) => console.error(`cloud-machines: hearing ${rec.name}'s threads: ${message(error)}`))
    }))
  }
  function unwatch(id: string) {
    watches.get(id)?.()
    watches.delete(id)
    seen.delete(id)
  }

  async function heard(id: string, threads: ThreadInfo[] | null) {
    if (!threads) {
      seen.set(id, { threads: seen.get(id)?.threads ?? null, reachable: false, at: Date.now() })
      return
    }
    seen.set(id, { threads, reachable: true, at: Date.now() })
    const now = Date.now()
    await change(id, (r) => {
      if (threads.some(busy)) r.lastBusyAt = now
      for (const thread of threads) {
        // A lead's lane, this daemon's or another's.
        if (!thread.parentAt) continue
        if (thread.status.state === 'working') delete r.lanes[thread.id]
        else if (r.lanes[thread.id]?.activeAt !== thread.activeAt) r.lanes[thread.id] = { activeAt: thread.activeAt, seenAt: now, title: thread.title }
      }
      const listed = new Set(threads.map((x) => x.id))
      for (const lane of Object.keys(r.lanes)) if (!listed.has(lane)) delete r.lanes[lane]
      // Enabled again by hand (Settings → Manage machines…): awake, as far as this goes.
      if (r.asleep && !r.waking && r.link && deps.host.entry(r.link)?.state !== 'disabled') { r.asleep = false; r.lastBusyAt = now }
    })
    if (threads.some((x) => x.status.state === 'working')) await keepAwake(id)
    await checkLanes(id)
  }

  /** Whether each finished lane's branch is landed yet, as Worktrees there says; said on the row while one isn't. */
  async function checkLanes(id: string, only?: (lane: Lane) => boolean) {
    const rec = find(id)
    if (!rec?.link) return
    const link = rec.link
    const asks = Object.entries(rec.lanes).filter(([, lane]) => lane.unlanded !== false && (!only || only(lane)))
    for (const [thread, lane] of asks) {
      const status = await deps.host.call(link, 'worktrees.status', { thread }).catch(() => undefined) as WorktreeStatus | null | undefined
      if (status === undefined) continue
      const unlanded = Boolean(status && !status.removed && !status.merged && status.ahead > 0)
      await change(id, (r) => {
        const now = r.lanes[thread]
        if (now && now.activeAt === lane.activeAt) r.lanes[thread] = { ...now, unlanded, ...(status?.branch ? { branch: status.branch } : {}) }
      })
    }
    await change(id, (r) => {
      const waiting = Object.values(r.lanes).filter((l) => l.unlanded).map((l) => l.branch ?? l.title ?? 'a lane')
      if (waiting.length) r.warnings.landing = `${waiting.length === 1 ? 'A branch waits' : `${waiting.length} branches wait`} to be landed: ${waiting.join(', ')}`
      else delete r.warnings.landing
    })
  }

  /** Why it can't sleep now, or nothing. */
  function holding(rec: Rec): string | undefined {
    const now = Date.now()
    const last = seen.get(rec.id)
    const threads = last?.threads
    if (threads?.some((x) => x.status.state === 'working')) return 'a thread there is working'
    if (threads?.some((x) => x.status.state === 'blocked')) return 'a thread there waits on you'
    const lane = Object.values(rec.lanes).find((l) => now - l.seenAt < t.graceMs)
    if (lane) return `a lane there finished ${Math.round((now - lane.seenAt) / 60_000)} min ago and its lead may not have read it yet`
    const landing = Object.values(rec.lanes).find((l) => l.unlanded && now - l.seenAt < t.landingMs)
    if (landing) return `a lane's branch there (${landing.branch ?? landing.title ?? 'a lane'}) waits to be landed`
    if (rec.commands['keep-awake']) return 'its agents were working a moment ago'
    if (rec.waking || rec.setup?.state === 'running') return 'it is busy'
    return undefined
  }

  async function keepAwake(id: string) {
    const rec = find(id)
    if (!rec?.boxId || rec.phase !== 'ready' || rec.commands['keep-awake'] || starting.has(id)) return
    starting.add(id)
    try {
      const p = await provider()
      const c = await p.run(rec.boxId, scriptArgv('keep-awake.sh', String(t.quietSeconds), String(t.keepAwakeEvery)), {
        timeoutSeconds: t.keepAwakeSeconds, key: `${id}-keep-awake-${rec.keptAwake ?? 0}`,
      })
      await change(id, (r) => { r.commands['keep-awake'] = c.id; delete r.warnings.awake })
    } catch (error) {
      // Asleep already (its idle timer was quicker): nothing to keep awake.
      if (error instanceof ProviderError && error.reason === 'box_not_running') return
      console.error(`cloud-machines: keeping ${rec.name} awake: ${message(error)}`)
      await change(id, (r) => { r.warnings.awake = `Couldn't keep it awake while agents work: ${message(error)}` })
    } finally {
      starting.delete(id)
    }
  }

  async function workOf(rec: Rec): Promise<Work | undefined> {
    if (!rec.project || !rec.boxId) return undefined
    const ran = await exec(rec, scriptArgv('work.sh', dirOf(rec), rec.branch ?? 'main'))
    const line = ran.stdout.trim().split('\n').pop() ?? '{}'
    const parsed = JSON.parse(line) as { branches?: string[]; dirty?: string[]; sessions?: number }
    return { at: Date.now(), branches: parsed.branches ?? [], dirty: (parsed.dirty ?? []).map((d) => d.replace(`${rec.home}/`, '~/')), sessions: parsed.sessions ?? 0 }
  }

  async function sleepNow(id: string, by: 'idle' | 'user') {
    return exclusive(id, async () => {
      const rec = must(id)
      if (rec.phase !== 'ready' || !rec.link) throw new RpcError('not_ready', `${rec.name} isn't ready`)
      if (rec.asleep) return
      const why = holding(rec)
      if (why) {
        if (by === 'user') throw new RpcError('busy', `Not now: ${why}`)
        return
      }
      const p = await provider()
      const b = await p.get(rec.boxId!)
      let sessions = 0
      const sleeping = Date.now()
      if (b?.state === 'running') {
        const work = await workOf(rec).catch((error) => { console.error(`cloud-machines: reading ${rec.name}'s work: ${message(error)}`); return undefined })
        if (work) await change(id, (r) => { r.work = work })
        sessions = work?.sessions ?? 0
      }
      // Someone in a terminal there over ssh (pausing drops their connection). Superego's own link has no terminal.
      if (sessions) {
        if (by === 'user') throw new RpcError('busy', 'Not now: someone is logged in there over ssh')
        // Said on its row: a terminal left open would keep it awake, and billing, with nothing to show for it.
        await change(id, (r) => { r.warnings.session = 'Kept awake: someone is logged in there over ssh' })
        return
      }
      if (rec.warnings.session) await change(id, (r) => { delete r.warnings.session })
      // Looked at again last thing: a thread may have started meanwhile, and snoozed threads (which run on, out of the
      // list the watch follows) are asked for apart.
      const snoozed = await deps.host.call(rec.link, 'thread.list', { snoozed: true }).catch(() => []) as ThreadInfo[] | null
      const still = (Array.isArray(snoozed) ? snoozed : []).some((x) => x.status.state === 'working') ? 'a snoozed thread there is working' : holding(find(id)!)
      if (still) {
        if (by === 'user') throw new RpcError('busy', `Not now: ${still}`)
        return
      }
      await deps.host.update(rec.link, false)
      if (b?.state === 'running') await p.pause(rec.boxId!)
      await change(id, (r) => { r.asleep = true; r.sleptAt = sleeping; delete r.warnings.sleep })
    })
  }

  async function wakeNow(id: string) {
    return exclusive(id, async () => {
      const rec = must(id)
      if (rec.phase !== 'ready' || !rec.link || !rec.boxId) throw new RpcError('not_ready', `${rec.name} isn't ready`)
      await change(id, (r) => { r.waking = true })
      try {
        const p = await provider()
        const b = await p.get(rec.boxId)
        if (!b) throw new RpcError('gone', `${rec.name}'s Box is gone`)
        if (b.state !== 'running') await p.start(rec.boxId)
        await deps.host.update(rec.link, true)
        await change(id, (r) => { r.asleep = false; r.lastBusyAt = Date.now() })
        await connected(rec.link, deps.signal)
        await resume(find(id)!)
        await signedIn(find(id)!)
        await change(id, (r) => { delete r.warnings.wake })
      } catch (error) {
        // Not up after all: disabled and paused again, so it isn't left starting and being woken.
        const why = plain(error)
        console.error(`cloud-machines: waking ${rec.name}: ${why}`)
        await quiet(rec)
        try {
          const p = await provider()
          if ((await p.get(rec.boxId))?.state === 'running') await p.pause(rec.boxId)
        } catch (pauseError) {
          console.error(`cloud-machines: pausing ${rec.name} after a failed wake: ${message(pauseError)}`)
        }
        await change(id, (r) => { r.asleep = true; r.warnings.wake = `Waking failed: ${why}` })
        throw new RpcError('wake_failed', `Waking failed: ${why}`)
      } finally {
        await change(id, (r) => { delete r.waking; r.lastBusyAt = Date.now() })
      }
    })
  }

  async function tick() {
    const now = Date.now()
    const span = Math.min(now - lastTick, t.tickMs * 2)
    lastTick = now
    if (!kept.machines.length) return
    let p: Provider
    try { p = await provider() } catch { return }
    let boxes: Map<string, Box>
    try {
      boxes = new Map((await p.list({})).map((b) => [b.id, b]))
      if (problem) { problem = undefined; publish() }
    } catch (error) {
      console.error(`cloud-machines: listing Boxes: ${message(error)}`)
      // Said on the page: what it shows may be behind, and nothing sleeps meanwhile.
      problem = `Couldn't reach ${p.name}: ${plain(error)}`
      publish()
      return
    }
    for (const rec of [...kept.machines]) {
      if (!rec.boxId || rec.phase === 'deleting') continue
      const b = boxes.get(rec.boxId)
      if (!b) {
        if (rec.phase === 'ready' && !rec.warnings.gone) {
          const there = await p.get(rec.boxId).catch(() => undefined)
          const words = there
            ? `${rec.name}'s Box no longer carries cloud-machines' label: left alone`
            : `${rec.name}'s Box is gone (deleted at ${p.name}): Delete removes it here`
          await change(rec.id, (r) => { r.warnings.gone = words })
          deps.problem(words)
        }
        continue
      }
      await change(rec.id, (r) => {
        if (b.state === 'running') r.cost.seconds += span / 1000
        r.expiresAt = b.expiresAt
        r.boxState = b.state
        delete r.warnings.gone
        if (b.state === 'failed') r.warnings.boxfailed = `The Box failed${b.failure ? `: ${b.failure}` : ''}`
        else delete r.warnings.boxfailed
      })
      if (rec.phase !== 'ready') continue
      // Keep-awake: ended, it's let go; ended at its limit while work goes on, started again.
      const ka = rec.commands['keep-awake']
      if (ka) {
        const c = await p.command(rec.boxId, ka).catch(() => null)
        if (!c || ended(c.state)) {
          await change(rec.id, (r) => { delete r.commands['keep-awake']; r.keptAwake = (r.keptAwake ?? 0) + 1 })
          if (seen.get(rec.id)?.threads?.some((x) => x.status.state === 'working')) await keepAwake(rec.id)
        }
      }
      if (rec.resumeCheckAt && now >= rec.resumeCheckAt && b.state === 'running') {
        const ran = await exec(rec, scriptArgv('resume.sh', dirOf(rec), 'check'), { env: { SUPEREGO_CLOUD_BOX: rec.boxId } }).catch(() => null)
        if (ran) await heardResume(rec, ran.stdout)
      }
      // Lanes whose branch waited to be landed: looked at again, at most each minute.
      if (b.state === 'running' && Object.values(rec.lanes).some((l) => l.unlanded) && now - (laneLooks.get(rec.id) ?? 0) > 60_000) {
        laneLooks.set(rec.id, now)
        await checkLanes(rec.id, (l) => Boolean(l.unlanded))
      }
      await warnExpiry(rec)
      if (rec.asleep || rec.waking) continue
      const last = seen.get(rec.id)
      if (b.state === 'asleep' && last?.threads && !holding(rec) && !last.threads.some(busy)) {
        // It slept by itself (its idle timer): disabled, so the reconnect doesn't wake it again.
        await exclusive(rec.id, async () => {
          if (holding(find(rec.id)!)) return
          await deps.host.update(rec.link!, false)
          await change(rec.id, (r) => { r.asleep = true; r.sleptAt = Date.now() })
        }).catch(async (error) => {
          console.error(`cloud-machines: disabling ${rec.name}: ${message(error)}`)
          await change(rec.id, (r) => { r.warnings.sleep = `Couldn't let it sleep: ${message(error)}` })
        })
        continue
      }
      if (b.state === 'running' && last?.reachable && last.threads && now - rec.lastBusyAt >= (t.idleMs ?? deps.idleSeconds() * 1000)) {
        await sleepNow(rec.id, 'idle').catch(async (error) => {
          console.error(`cloud-machines: letting ${rec.name} sleep: ${message(error)}`)
          await change(rec.id, (r) => { r.warnings.sleep = `Couldn't let it sleep: ${plain(error)}` })
        })
      }
    }
  }

  /** Whether what's unlanded there was read since it last slept (else it's as unknown as it gets). */
  const workFresh = (rec: Rec) => Boolean(rec.work && (!rec.sleptAt || rec.work.at >= rec.sleptAt))

  async function warnExpiry(rec: Rec) {
    const key = `expiry-${rec.expiresAt}`
    const fresh = workFresh(rec)
    const branches = rec.work?.branches.length ?? 0
    const dirty = rec.work?.dirty.length ?? 0
    // A project's machine with nothing to lose (read since it slept): no word. Anything unknown counts as something.
    const quiet = !rec.project || (fresh && !branches && !dirty)
    if (!rec.expiresAt || quiet || rec.expiresAt - Date.now() > t.expiryWarnMs) {
      if (rec.warnings.expiry) await change(rec.id, (r) => { delete r.warnings.expiry })
      return
    }
    const days = Math.max(0, Math.round((rec.expiresAt - Date.now()) / (24 * 3600_000)))
    const when = `${rec.name} is deleted ${days ? `in ${days} day${days === 1 ? '' : 's'}` : 'today'} unless it's woken`
    const words = fresh
      ? `${when}, with ${branches} unlanded branch${branches === 1 ? '' : 'es'} and ${dirty} uncommitted worktree${dirty === 1 ? '' : 's'}`
      : `${when}; what it has that isn't landed wasn't checked before it slept`
    await change(rec.id, (r) => { r.warnings.expiry = words })
    if (!rec.told?.includes(key)) {
      deps.problem(words)
      await change(rec.id, (r) => { r.told = [...(r.told ?? []), key] })
    }
  }

  // ---------------------------------------------------------------- what the window sees

  function shownOf(rec: Rec): Shown {
    if (rec.purpose === 'template') return rec.phase === 'failed' ? 'failed' : 'template'
    if (rec.phase === 'deleting') return 'deleting'
    if (rec.phase === 'failed') return 'failed'
    if (rec.phase === 'creating') return STEPS[rec.next] === 'setup' ? 'setting up' : 'creating'
    if (rec.waking) return 'waking'
    // As the provider last said, where that's something other than awake or asleep.
    if (rec.boxState === 'failed') return 'failed'
    if (rec.boxState === 'deleting') return 'deleting'
    if (rec.boxState === 'unknown') return 'unknown'
    if (rec.setup?.state === 'running') return 'setting up'
    if (rec.asleep) return 'asleep'
    if (rec.setup?.state === 'failed') return 'setup failed'
    return 'awake'
  }

  function overview(): Omit<Overview, 'configured'> {
    const rate = (size: string) => deps.sizes.find((s) => s.id === size)?.dollarsPerHour ?? 0
    const machines: MachineView[] = kept.machines.map((rec) => ({
      id: rec.id, name: rec.name, shown: shownOf(rec), size: rec.size,
      ...(rec.project ? { project: { id: rec.project.id, name: rec.project.name } } : {}),
      ...(rec.environment ? { environment: rec.environment } : {}),
      ...(rec.link ? { link: rec.link } : {}),
      steps: STEPS.flatMap((step) => rec.steps.filter((s) => s.step === step)),
      ...(rec.error ? { error: rec.error } : {}),
      warnings: Object.values(rec.warnings),
      cost: rec.cost.seconds / 3600 * rate(rec.size),
      ...(rec.setup ? { setup: { state: rec.setup.state, at: rec.setup.at, ...(rec.setup.code !== undefined ? { code: rec.setup.code } : {}) } } : {}),
      ...(rec.work ? { work: rec.work } : {}),
      ...(rec.expiresAt !== undefined ? { expiresAt: rec.expiresAt } : {}),
      ...(rec.purpose === 'template' ? { template: true } : {}),
      // What Retry does: the step that failed again, or (a machine whose Box failed or couldn't start) a wake.
      ...(rec.phase === 'failed' ? { retry: 'create' as const } : rec.phase === 'ready' && (rec.boxState === 'failed' || rec.warnings.wake) ? { retry: 'wake' as const } : {}),
      workFresh: workFresh(rec),
    }))
    return {
      machines,
      templates: kept.templates.map((x) => ({
        snapshot: x.snapshot, kind: x.kind, size: x.size, createdAt: x.createdAt, state: 'complete',
        ...(x.project ? { project: x.project } : {}),
      })),
      ...(problem ? { problem } : {}),
    }
  }

  // ---------------------------------------------------------------- the user's actions

  async function create(input: NewMachine & { purpose?: Rec['purpose'] }) {
    if (input.name !== undefined && !NAME.test(input.name)) throw new RpcError('invalid_params', 'A name is lowercase letters, digits and dashes')
    const sizes = deps.sizes.map((s) => s.id)
    if (!sizes.includes(input.size)) throw new RpcError('invalid_params', `No size ${input.size}: ${sizes.join(', ')}`)
    await deps.provider()
    let project: Rec['project']
    if (input.project) {
      const p = await deps.project(input.project)
      if (!p) throw new RpcError('not_found', `No project ${input.project}`)
      const source = p.paths[0]
      if (!source) throw new RpcError('no_checkout', `${p.name} has no folder on this machine`)
      await deps.git.run(source, ['rev-parse', 'HEAD']).catch(() => { throw new RpcError('no_checkout', `${p.name} isn't a git checkout with a commit here (${source})`) })
      project = { id: p.id, name: p.name, slug: slugOf(p.name), source }
    }
    const source = await deps.superegoSource()
    const id = `cm-${Date.now().toString(36)}${random()}`
    const purpose = input.purpose ?? 'machine'
    const name = input.name ?? (purpose === 'template' ? `sgcm-template-${random()}` : `${project?.slug ?? 'superego'}-${random()}`)
    const rec: Rec = {
      id, name, size: input.size, purpose, saveTemplate: Boolean(input.saveTemplate),
      ...(input.environment ? { environment: input.environment } : {}),
      ...(project ? { project } : {}),
      createdAt: Date.now(), phase: 'creating', next: 0, steps: [], attempt: 0,
      superegoWanted: source.commit, superegoSource: source.dir, superegoName: `${source.name}${source.warning ? `; ${source.warning}` : ''}`,
      commands: {}, warnings: {}, asleep: false, lastBusyAt: Date.now(), lanes: {}, cost: { seconds: 0 },
    }
    kept.machines.push(rec)
    await save()
    void exclusive(id, () => pipeline(id))
    return { id, name }
  }

  async function retry(id: string) {
    const rec = must(id)
    if (rec.phase !== 'failed') throw new RpcError('not_failed', `${rec.name} hasn't failed`)
    await change(id, (r) => {
      r.phase = 'creating'
      r.attempt++
      delete r.error
      // A step that failed is run again from its start; a command of it that ended isn't followed again.
      const step = STEPS[r.next]
      if (step) delete r.commands[step]
    })
    void exclusive(id, () => pipeline(id))
    return { id }
  }

  async function remove(id: string) {
    const rec = must(id)
    controllers.get(id)?.abort()
    return exclusive(id, async () => {
      await change(id, (r) => { r.phase = 'deleting'; delete r.error })
      try {
        unwatch(id)
        if (rec.link) await deps.host.remove(rec.link).catch((error) => {
          if (!/no machine|not found/i.test(message(error))) throw error
        })
        if (rec.boxId) await (await provider()).remove(rec.boxId)
        kept.machines = kept.machines.filter((m) => m.id !== id)
        await deps.logs.drop(id)
        await save()
      } catch (error) {
        await change(id, (r) => { r.phase = 'failed'; r.error = `Delete failed: ${message(error)}` })
        throw error
      }
    })
  }

  async function rerunSetup(id: string) {
    const rec = must(id)
    if (!rec.project) throw new RpcError('no_project', `${rec.name} has no project to set up`)
    if (rec.phase !== 'ready' || !rec.boxId) throw new RpcError('not_ready', `${rec.name} isn't ready`)
    const p = await provider()
    const b = await p.get(rec.boxId)
    if (!b) throw new RpcError('gone', `${rec.name}'s Box is gone`)
    if (b.labels[LABEL] !== deps.machineId) throw new RpcError('not_ours', `${b.name} isn't a Box this machine's cloud-machines made: left alone`)
    if (rec.asleep) await wakeNow(id)
    void exclusive(id, async () => {
      try { await runSetup(find(id)!, deps.signal, false) } catch (error) {
        if (deps.signal.aborted) return
        await change(id, (r) => { r.setup = { state: 'failed', at: Date.now(), code: null }; r.warnings.setup = `Setup didn't run: ${message(error)}` })
      }
    })
    return { id }
  }

  /** A template made again now, on a small builder Box (a template's clones are never smaller), deleted after. */
  async function rebuild(projectId: string | undefined, choice: { saveTemplate?: boolean; environment?: string | null }) {
    if (projectId && !choice.saveTemplate) throw new RpcError('not_opted_in', 'This project doesn’t save a template: turn that on first')
    return create({ size: 'small', ...(projectId ? { project: projectId } : {}), ...(choice.environment ? { environment: choice.environment } : {}), saveTemplate: true, purpose: 'template' })
  }

  async function start() {
    kept = await deps.file.read()
    started = true
    for (const rec of kept.machines) {
      if (rec.phase === 'creating') void exclusive(rec.id, () => pipeline(rec.id))
      else if (rec.phase === 'deleting') void remove(rec.id).catch(() => {})
      else if (rec.phase === 'ready') {
        watch(rec)
        if (rec.setup?.state === 'running' && !rec.setup.inCreation) {
          void exclusive(rec.id, async () => { await runSetup(rec, deps.signal, false).catch(() => {}) })
        }
        if (rec.waking) void wakeNow(rec.id).catch((error) => console.error(`cloud-machines: waking ${rec.name}: ${message(error)}`))
      }
    }
    publish()
    const timer = setInterval(() => { void tick().catch((error) => console.error(`cloud-machines: ${message(error)}`)) }, t.tickMs)
    timer.unref?.()
    deps.signal.addEventListener('abort', () => {
      clearInterval(timer)
      for (const stop of watches.values()) stop()
      watches.clear()
    }, { once: true })
  }

  async function applyIdle() {
    const p = await provider()
    for (const rec of kept.machines) {
      if (rec.boxId && rec.phase !== 'deleting') await p.setIdle(rec.boxId, deps.idleSeconds()).catch((error) => console.error(`cloud-machines: idle timer of ${rec.name}: ${message(error)}`))
    }
  }

  /** What Delete says first: what isn't landed (read now if it's awake), and the threads working or waiting there. */
  async function work(id: string): Promise<Before> {
    const rec = must(id)
    let failed: string | undefined
    if (rec.phase === 'ready' && !rec.asleep && rec.boxId && rec.project) {
      try {
        const now = await workOf(rec)
        if (now) await change(id, (r) => { r.work = now; delete r.sleptAt })
      } catch (error) {
        failed = message(error)
      }
    }
    const after = find(id)!
    const threads = seen.get(id)?.threads ?? []
    return {
      work: after.work ?? null, fresh: !failed && workFresh(after), ...(failed ? { failed } : {}),
      working: threads.filter((x) => x.status.state === 'working').map((x) => x.title),
      waiting: threads.filter((x) => x.status.state === 'blocked').map((x) => x.title),
    }
  }

  /** A template deleted by the user: its snapshot, which is this extension's. */
  async function forgetTemplate(snapshot: string) {
    if (!kept.templates.some((x) => x.snapshot === snapshot)) throw new RpcError('not_found', 'No such template')
    await (await provider()).snapshotRemove(snapshot)
    kept.templates = kept.templates.filter((x) => x.snapshot !== snapshot)
    await save()
  }

  return {
    start, tick, create, retry, remove, rerunSetup, rebuild, applyIdle, work, overview, forgetTemplate,
    wake: wakeNow,
    sleep: (id: string) => sleepNow(id, 'user'),
    byLink: (link: string) => kept.machines.find((m) => m.link === link),
    kept: () => kept,
    started: () => started,
    idle: async (id: string) => { await (locks.get(id) ?? Promise.resolve()) },
    holding: (id: string) => holding(must(id)),
  }
}

export type Engine = ReturnType<typeof createEngine>
