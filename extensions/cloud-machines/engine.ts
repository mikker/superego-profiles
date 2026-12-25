// The work, apart from Superego's API so tests can drive it: making a cloud machine step by step (each step resumable
// across a daemon restart and retried from where it failed), for one thread (`prepare`, a place's) or to keep; running a
// project's .agents/setup and .agents/resume; saying when a machine may sleep; and what the core asks of the machines it
// runs (`owner`: how one stands, start it, stop it, delete it).
//
// The core has the say over a machine once it's added: it links to it, puts it to sleep, wakes and deletes it, one thing
// at a time, asking here. Nothing here starts or stops the Box of a machine that's been added but as it's asked to.
//
// Every call that changes a Box goes through `guarded`: it must carry this machine's label, so nothing here ever
// touches a Box it didn't make. A project's scripts run only through the provider's API on such a Box (and refuse on
// any other: guard.sh), never on this computer or a machine added by hand.
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { RpcError, type JobHandle, type Json, type MachineArchive, type MachineEntry, type MachineKind, type MachineOwner, type MachineStands, type PlaceStart, type ThreadInfo, type WorktreeStatus } from 'superego'
import { ended, ProviderError, type Box, type Command, type NewBox, type Provider, type Size } from './provider.ts'
import { QUESTION, type Asking } from './github.ts'
import { githubHelper, headOf, identityOf, originOf, push, scriptArgv, setupHashAt, type Git, type SuperegoSource } from './local.ts'
import { bringHome, letGoOf, NeedsVm, packedVm, packHome, printOf, type HandOver, type Inventory, type Pack, type Place, type Remembered, type Vm } from './archive.ts'
import { archiveOf, gather, type Copied } from './copies.ts'
import { modelsOf, withReport, type Reported } from './models.ts'
import { makeRoom, pick, sameFamily, type Template } from './templates.ts'
import {
  KIND_ICON, LABEL, RECORD_LABEL, PROVIDER_NAMES, STEP_WORDS, type Before, type GitHubAccessRow, type MachineView, type Overview, type Shown, type Step, type StepLog, type Work,
} from './shared.ts'

/** Where Superego is installed on a Box: apart from every project's checkout (one called Superego too). */
export const SUPEREGO_DIR = '.superego-cloud/superego'

/** How long Superego there may be held still for a last look before it's paused: past what the core gives a stop. A pause takes up to a minute. */
const HELD_SECONDS = 400

export const STEPS: Step[] = ['box', 'claim', 'tools', 'superego', 'base-template', 'checkout', 'setup', 'project-template', 'copies', 'github', 'daemon', 'add', 'resume', 'discard']

/** The step a record of 0.1's was at: its resume came before there was a step that adds it. */
const stepBefore = (next?: number): Step | 'end' => { const step = STEPS_BEFORE[next ?? STEPS_BEFORE.length] ?? 'end'; return step === 'resume' ? 'add' : step }
/** The step after one, or that there's none. */
const after = (step: Step): Step | 'end' => STEPS[STEPS.indexOf(step) + 1] ?? 'end'
/** As 0.1 had them: a record of its says where it was by a place among these (`next`). */
const STEPS_BEFORE: Step[] = ['box', 'claim', 'tools', 'superego', 'base-template', 'checkout', 'setup', 'project-template', 'daemon', 'resume', 'discard']

export type Rec = {
  id: string
  /** The Box's; `label`, what the user calls it (its thread's title). */
  name: string
  label?: string
  size: string
  environment?: string
  /** `machine`: one to work on; `template`: a builder Box, deleted once its template is saved (Rebuild). */
  purpose: 'machine' | 'template'
  /** Whose Box it is: the provider's id, and the account it's in there. */
  provider: string
  account?: string
  /** The start (`PlaceStart.id`) of the one thread it's made for. Absent: made to keep. */
  start?: string
  /** `id`: the project's here; absent for a folder in none. `source`: the checkout it's pushed from. */
  project?: { id?: string; name: string; slug: string; source: string }
  /** What it gets of the checkout: a commit, the branch that was on, and the branch to be on there (else that one). */
  given?: { commit: string; base: string; branch?: string; sub?: string }
  /** A create asked for, until it's known whether a Box came of it: asked again as it was, it's never a second. */
  creating?: NewBox
  /** How many creates are settled: the next one's Idempotency-Key. */
  creates?: number
  saveTemplate: boolean
  createdAt: number
  phase: 'creating' | 'ready' | 'failed' | 'deleting'
  /** The step it's at, by name: the steps there are change with versions. `end`: all done. */
  step: Step | 'end'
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
  lastBusyAt: number
  /** Lanes there (started from this machine) that finished, as first seen: the machine stays up a while after. */
  lanes: Record<string, Lane>
  /** When it last went to sleep: work read before then is what it had. */
  sleptAt?: number
  /** Asked to sleep: its work was read from this moment on, so it's what it sleeps with. */
  readSince?: number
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
  /** Its models were read once, as it was new: what the next one like it will have. */
  reported?: boolean
  /** When it was last started and stopped to put its deletion off. */
  refreshedAt?: number
  /** Being put away, and not done: said before its Box would be deleted, whatever's on it. */
  leaving?: boolean
  /** The core has had it (one it no longer has isn't one it's yet to get). */
  had?: boolean
  /** The provider shows no such Box. */
  vanished?: boolean
  updating?: boolean
  /** How many times its Superego was updated: the next one's commands. */
  updates?: number
  /** Its archive, or its deletion, as far as it's gone (archive.ts); `every`: of all the projects there, as a kept one's is. */
  archive?: Remembered
  every?: boolean
  /** Everything there was stopped for the last look (box/quiet.sh): starting it brings that back. */
  stilled?: boolean
  /** The checkouts here with refs of ours that hold what it went to sleep with (archive.ts): let go of as it goes. */
  holds?: string[]
  /** Superego there was held still for a last look as it was paused (box/still.py): let go again as it's started. */
  held?: boolean
  /** Its provider gave its last sleep no sign (`slept`): it isn't packed for the next, until one is seen. */
  unsigned?: boolean
  /** What it had, by its inventory's hash, when that couldn't all be brought here in time: not tried again as it is. */
  tooMuch?: string
  told?: string[]
  /** The repositories besides its own the user gave it GitHub access to, each a project's (a kept one's); and what git and gh there were set up with last, hashed. */
  github?: { project: string; repository: string }[]
  githubAs?: string
}

/**
 * A lane there (a thread another machine's lead started) that finished, as first seen: the machine stays up a while
 * after, for its lead to read it, and longer while its branch waits to be landed.
 */
export type Lane = { activeAt: number; seenAt: number; title?: string; branch?: string; unlanded?: boolean }

/** A Box with this extension's label that no record here knows: stopped, and shown for the user to delete. */
export type Left = { provider: string; box: string; name: string; /** Not stopped yet, as last looked. */ running?: true }

export type Kept = { version: 1; machines: Rec[]; templates: Template[]; left?: Left[]; /** The environment a machine last got, by provider. */ environments?: Record<string, string> }
export const EMPTY: Kept = { version: 1, machines: [], templates: [] }

export type Host = {
  /** An owned machine reached with ssh at `target`, by the id it's given; `thread`, the start it's for. */
  add(machine: { target: string; label: string; kind: MachineKind; thread?: string }): Promise<string>
  /** How the machines it adds are run, and those it added before it said so, to take over. Once. */
  own(owner: MachineOwner, claim: { id: string; target: string; kind: MachineKind }[]): void
  /** The core starts it and stops it again, linked to by nothing. */
  refresh(link: string): Promise<void>
  /** The core puts it to sleep: refused (`busy`) while anything there works. */
  sleep(link: string): Promise<unknown>
  /** Take one off the list that isn't owned (added before there were owned ones). */
  remove(link: string): Promise<void>
  entries(): MachineEntry[]
  watch(link: string, listener: (threads: ThreadInfo[] | null) => void): () => void
  call(link: string, method: string, params: unknown): Promise<unknown>
  /** This machine's projects as another machine joins them (`project.records`). */
  records(): Promise<{ id: string }[]>
  /** Where git pushes a folder of the Box (`dir`, from its home). */
  gitUrl(box: { target: string; home: string }, dir: string): string
  /** Why this Superego can't run them, if it can't. */
  lacking(): string | undefined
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
  pollMs: number
  quietSeconds: number
  keepAwakeEvery: number
  keepAwakeSeconds: number
  setupSeconds: number
  resumeWait: number
  /** How long a new machine's link is waited for before its first .agents/resume, which runs without it then. */
  linkMs: number
  /** Warned this long before the provider deletes a sleeping Box with unlanded work. */
  expiryWarnMs: number
  /** A kept one is started and stopped this long before it would be deleted, and tried again as often if that fails. */
  refreshMs: number
  refreshAgainMs: number
  /** How long a finished lane's unlanded branch holds its machine up, for its lead to land it. */
  landingMs: number
  /** With no machines, how often what may have been left behind is looked for. */
  leftMs: number
  /** A Box that can't be deleted yet: how often it's asked again, and how many times (within the core's 5 minutes). */
  removeAgainMs: number
  removeTries: number
  /** How long after a pause its sign (when the Box would be deleted) may take to show. */
  signMs: number
  /** How long a snapshot may stay pending. */
  snapshotMs: number
  /** Nothing working this long, it sleeps: unset, the idle setting's minutes (a test's shorter). */
  idleMs?: number
}
export const TIMING: Timing = {
  tickMs: 30_000, graceMs: 10 * 60_000, pollMs: 1_000, quietSeconds: 90, keepAwakeEvery: 15,
  keepAwakeSeconds: 12 * 3600, setupSeconds: 20 * 60, resumeWait: 10, linkMs: 60_000, expiryWarnMs: 3 * 24 * 3600_000, refreshMs: 2 * 24 * 3600_000, refreshAgainMs: 3600_000,
  landingMs: 2 * 3600_000, snapshotMs: 30 * 60_000, leftMs: 10 * 60_000, removeAgainMs: 10_000, removeTries: 24, signMs: 5_000,
}

export type Deps = {
  /** A provider by its id, with the user's key for it; without one, a throw saying where it goes. */
  provider(id: string): Promise<Provider>
  /** The core has been told how the machines are run: it may be offered places to make more. */
  owned(): void
  sizes: Size[]
  /** This extension's name, as machines it owns say it. */
  extension: string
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
  /** What of the user's own is copied to a new machine, as they chose; and a folder for making it ready. */
  copied(): Promise<Copied[]>
  scratch: string
  /** What new machines reported of their models, kept apart from the rest: it's long, and seldom changes. */
  models: { read(): Promise<Reported[]>; save(reports: Reported[]): Promise<void> }
  project(id: string): Promise<{ id: string; name: string; paths: string[] } | undefined>
  /** GitHub access (github.ts): what a machine that asks is answered, the repositories it's told of, and what it was given taken back. */
  github: {
    asked(vm: Asking, params: Json | undefined, signal: AbortSignal): Promise<Json>
    tells(vm: Asking): Promise<string[]>
    letGo(id: string): Promise<void>
    grants(): { id: string; repository: string }[]
    ownOf(vm: Asking): Promise<{ id: string; repository?: string } | undefined>
  }
  publish(overview: Omit<Overview, 'configured'>): void
  problem(message: string): void
  timing: Timing
  signal: AbortSignal
}

export type NewMachine = { provider?: string; name?: string; size: string; project?: string; environment?: string | null; saveTemplate?: boolean }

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
/** The id of the record of a start, so what was made for it is found by it alone. */
const idOf = (start: string) => `cm-${start.replace(/^start\./, '')}`
/** Longer, a project's record is joined without its icon's bytes: a command's argument has an end. */
const JOIN_BYTES = 100_000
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
    account: () => provider.account(),
    write: guard(provider.write.bind(provider)),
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
  /** Asked for its models since it was last linked to. */
  const modelled = new Set<string>()
  /** Machines being added: asked about by the core before their ids are written down. */
  const adding = new Set<Promise<unknown>>()
  /** What's being brought here as a machine goes to sleep, by its record: over before its Box is paused. */
  const packing = new Map<string, Promise<unknown>>()
  /** Being archived: up until it asks something, or is done. */
  const archiving = new Set<string>()
  /** The job each record's making is followed by, while it is. */
  const jobs = new Map<string, JobHandle>()
  /** Whether the core has been told how these machines are run; and why it hasn't, meanwhile. */
  let owning = false
  let notOwning = 'Cloud machines is starting'
  let lastTick = Date.now()
  let lookedAt = 0
  let problem: string | undefined
  const laneLooks = new Map<string, number>()

  const providerOf = async (id: string) => guarded(await deps.provider(id), deps.machineId, (id) => kept.templates.some((x) => x.snapshot === id))
  const byLink = (link: string) => kept.machines.find((m) => m.link === link)
  const entryOf = (rec: Rec) => rec.link ? deps.host.entries().find((e) => e.id === rec.link) : undefined
  const isOwned = (rec: Rec) => entryOf(rec)?.owner === deps.extension
  const kindOf = (rec: Rec): MachineKind => ({ icon: KIND_ICON, detail: PROVIDER_NAMES[rec.provider] ?? rec.provider, noun: 'VM' })
  const find = (id: string) => kept.machines.find((m) => m.id === id)
  const must = (id: string) => {
    const rec = find(id)
    if (!rec) throw new RpcError('not_found', `No cloud machine ${id}`)
    return rec
  }

  /**
   * Do `work` for each record, each on its own and beside the others: the rule wherever they're gone through. One that
   * throws has that said on its row, under `what`, until it no longer does; one that never answers holds up only itself,
   * and isn't begun again meanwhile. Resolves once all are done.
   */
  const underway = new Set<string>()
  async function each(what: string, words: string, records: readonly Rec[], work: (rec: Rec) => unknown) {
    await Promise.all(records.map(async (rec) => {
      const key = `${what}:${rec.id}`
      if (underway.has(key)) return
      underway.add(key)
      try {
        await work(rec)
        if (find(rec.id)?.warnings[what]) await change(rec.id, (r) => { delete r.warnings[what] })
      } catch (error) {
        if (!deps.signal.aborted) await say(rec.id, what, `${words}: ${plain(error)}`)
      } finally { underway.delete(key) }
    }))
  }
  /** Something wrong with one machine, on its row and in the console; that it can't be written down is no failure of its own. */
  async function say(id: string, what: string, words: string) {
    const rec = find(id)
    if (!rec || rec.warnings[what] === words) return
    console.error(`cloud-machines: ${rec.name}: ${words}`)
    await change(id, (r) => { r.warnings[what] = words }).catch((error) => console.error(`cloud-machines: writing that down: ${message(error)}`))
  }
  /** Work on one machine that nobody waits for: after what's under way with it, and never thrown to no one. */
  function later(id: string, words: string, work: () => Promise<unknown>) {
    void exclusive(id, work).then(
      () => { if (find(id)?.warnings.later) return change(id, (r) => { delete r.warnings.later }) },
      (error) => { if (!deps.signal.aborted) return say(id, 'later', `${words}: ${plain(error)}`) },
    ).catch((error) => console.error(`cloud-machines: ${message(error)}`))
  }

  let publishing = false
  function publish() {
    if (publishing) return
    publishing = true
    queueMicrotask(() => {
      publishing = false
      if (deps.signal.aborted) return
      try { deps.publish(overview()) } catch (error) { console.error(`cloud-machines: showing the machines: ${message(error)}`) }
    })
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
    const over: Promise<unknown> = now.catch(() => {}).then(() => { if (locks.get(id) === over) locks.delete(id) })
    locks.set(id, over)
    return now
  }

  function log(rec: Rec, kind: string, text: string) {
    const line = text.endsWith('\n') ? text : `${text}\n`
    if (kind === 'create') jobs.get(rec.id)?.log(line)
    return deps.logs.append(rec.id, kind, line).catch((error) => console.error(`cloud-machines: log: ${message(error)}`))
  }

  // ---------------------------------------------------------------- commands on the Box

  /** `says`: its last line is words of ours, and why it failed. */
  async function exec(rec: Rec, argv: string[], options: { env?: Record<string, string>; timeoutSeconds?: number; log?: string; says?: true } = {}) {
    const p = await providerOf(rec.provider)
    const ran = await p.exec(rec.boxId!, argv, { timeoutSeconds: options.timeoutSeconds ?? 60, ...(options.env ? { env: options.env } : {}) })
    if (options.log) await log(rec, options.log, ran.stdout)
    if (ran.state !== 'complete') throw new Error(`${argv[3] ?? argv[0]} ${ran.state}${ran.failure ? `: ${ran.failure}` : ''}`)
    if (ran.exitCode !== 0) throw new Error((options.says && ran.stdout.trim().split('\n').at(-1)) || `${argv[3] ?? argv[0]} exited ${ran.exitCode}`)
    return ran
  }

  /** A long command: started once (its id kept, so a restart follows the same one), its output to `kind`'s log. */
  async function long(rec: Rec, slot: string, argv: string[], options: { timeoutSeconds: number; env?: Record<string, string>; kind: string; signal: AbortSignal }): Promise<Command> {
    const p = await providerOf(rec.provider)
    const box = rec.boxId!
    let id = rec.commands[slot]
    if (id && !await p.command(box, id).catch(() => null)) id = undefined
    if (!id) {
      const c = await p.run(box, argv, { timeoutSeconds: options.timeoutSeconds, ...(options.env ? { env: options.env } : {}), key: `${box}-${slot}-${rec.attempt}` })
      id = c.id
      const started = id
      await change(rec.id, (r) => { r.commands[slot] = started })
    }
    // Read whole from the start: the provider keeps a command's output, so a restart's log is never half.
    await deps.logs.reset(rec.id, options.kind)
    let offset = 0
    const text = new TextDecoder()
    for (;;) {
      options.signal.throwIfAborted()
      try {
        for await (const chunk of p.output(box, id, offset, options.signal)) {
          offset += chunk.byteLength
          await deps.logs.append(rec.id, options.kind, chunk)
          jobs.get(rec.id)?.log(text.decode(chunk, { stream: true }))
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
  /** One whose answer is its output: read whole, and kept nowhere here. A failure says its exit code alone. */
  async function read(rec: Rec, what: string, argv: string[], timeoutSeconds: number, signal?: AbortSignal): Promise<string> {
    const p = await providerOf(rec.provider)
    const c = await p.run(rec.boxId!, argv, { timeoutSeconds })
    const chunks: Uint8Array[] = []
    let offset = 0
    for (let tries = 0; ;) {
      signal?.throwIfAborted()
      try {
        for await (const chunk of p.output(rec.boxId!, c.id, offset, signal)) { chunks.push(chunk); offset += chunk.byteLength }
      } catch (error) {
        if (signal?.aborted || ++tries > 10) throw error
        await sleep(t.pollMs * 2, undefined, signal ? { signal } : {})
      }
      const now = await p.command(rec.boxId!, c.id)
      if (!ended(now.state)) { await sleep(t.pollMs, undefined, signal ? { signal } : {}); continue }
      if (now.state !== 'complete' || now.exitCode !== 0) {
        console.error(`cloud-machines: ${what} on ${rec.name}: ${now.state === 'complete' ? `exited ${now.exitCode}` : now.state}`)
        throw new Error(`${what} ${now.state === 'complete' ? `failed (exit ${now.exitCode})` : now.state}`)
      }
      return Buffer.concat(chunks).toString('utf8')
    }
  }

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
        const current = kept.templates.find((x) => x.kind === 'base' && x.provider === rec.provider && x.superego === rec.superegoWanted && sizeFits(x.size, rec.size))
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
        if (!rec.project?.id || !rec.saveTemplate) return rec.project ? 'not saved for this project' : 'no project'
        if (!rec.setup?.inCreation || rec.setup.state !== 'ok') return 'setup didn’t run here'
        return undefined
      case 'copies': return rec.purpose === 'machine' ? undefined : 'a builder'
      case 'github': return rec.purpose === 'machine' ? undefined : 'a builder'
      case 'daemon': return rec.purpose === 'machine' ? undefined : 'a builder'
      case 'resume': return rec.purpose === 'machine' && rec.project ? undefined : rec.project ? 'a builder' : 'no project'
      case 'add': return rec.purpose === 'machine' ? undefined : 'a builder'
      case 'discard': return rec.purpose === 'template' ? undefined : 'kept'
      default: return undefined
    }
  }
  const sizeFits = (template: string, size: string) => ['small', 'default', 'large', 'xlarge'].indexOf(template) <= ['small', 'default', 'large', 'xlarge'].indexOf(size)

  const steps: Record<Step, (rec: Rec, signal: AbortSignal) => Promise<string | void>> = {
    async box(rec) {
      const p = await providerOf(rec.provider)
      if (!rec.account) { const account = await p.account(); await change(rec.id, (r) => { r.account = account }) }
      let note: string | undefined
      // Its Box, if one was made already (recorded, or made by a request whose answer never came back: a restart, a
      // timeout): taken up again, never a second one.
      let found = rec.boxId ? await stands(rec, p) : null
      if (!found) found = (await p.list({ [RECORD_LABEL]: rec.id })).find((b) => b.state !== 'deleting') ?? null
      if (!found && rec.creating) found = await asked(rec, p)
      if (!found) {
        const mine = kept.templates.filter((x) => x.provider === rec.provider)
        const template = rec.purpose === 'template'
          ? rec.project ? pick(mine.filter((x) => x.kind === 'base'), { superego: rec.superegoWanted!, size: rec.size }) : undefined
          : pick(mine, { ...(rec.project?.id ? { project: rec.project.id } : {}), superego: rec.superegoWanted!, size: rec.size })
        const from: Rec['from'] = template
          ? { kind: template.kind, snapshot: template.snapshot, superego: template.superego, ...(template.kind === 'project' ? { setupHash: template.setupHash ?? null, ...(template.checkout ? { checkout: template.checkout } : {}) } : {}) }
          : { kind: 'image' }
        const box: NewBox = {
          name: rec.name, size: rec.size, labels: { [LABEL]: deps.machineId, [RECORD_LABEL]: rec.id },
          ...(rec.environment ? { environment: rec.environment } : {}),
          ...(template ? { template: template.snapshot } : {}),
          // This record's alone: a start tried again after its VM was deleted has its id, and the provider remembers.
          idleSeconds: deps.idleSeconds(), key: `${rec.id}-${rec.createdAt.toString(36)}-box-${rec.creates ?? 0}`,
        }
        // On disk before it's asked for: whatever happens, this is the one there may be.
        await change(rec.id, (r) => { r.from = from; r.creating = box })
        try {
          found = await p.create(box)
        } catch (error) {
          // Refused the first time it's asked, nothing was made. Not answered, that isn't known: asked again as it was.
          if (!(error instanceof ProviderError) || error.unsettled) throw error
          await change(rec.id, (r) => { delete r.creating; r.creates = (r.creates ?? 0) + 1 })
          // A template that's gone (deleted elsewhere) is forgotten, so a retry starts from the next best; only once
          // the provider says the snapshot itself is gone (a 404 can be the environment's).
          if (template && (error.status === 404 || error.reason === 'snapshot_not_complete')) {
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
      await change(rec.id, (r) => { if (r.creating) { delete r.creating; r.creates = (r.creates ?? 0) + 1 } r.boxId = made.id; r.target = made.sshTarget ?? r.target; r.home = made.home })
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
      await push(deps.git, rec.superegoSource!, deps.host.gitUrl(box(rec), SUPEREGO_DIR), commit, 'refs/heads/main')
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
      if (!rec.given) throw new Error(`${p.source} isn't a git repository with a commit any more`)
      const { commit, base, branch = base } = rec.given
      const [origin, who, setupHash] = await Promise.all([originOf(deps.git, p.source), identityOf(deps.git, p.source), setupHashAt(deps.git, p.source, commit)])
      await exec(rec, scriptArgv('checkout.sh', dirOf(rec), origin, who.name, who.email), { log: 'create' })
      await push(deps.git, p.source, deps.host.gitUrl(box(rec), dirOf(rec)), commit, 'refs/superego/from')
      await exec(rec, scriptArgv('branch.sh', dirOf(rec), commit, branch, base), { log: 'create' })
      await change(rec.id, (r) => { r.checkout = commit; r.branch = base; r.setupHash = setupHash })
      return `${branch} at ${commit.slice(0, 7)}`
    },
    async setup(rec, signal) {
      const ok = await runSetup(rec, signal, true)
      if (rec.purpose === 'template' && !ok) throw new Error('.agents/setup failed: no template saved (its log says why)')
      if (!ok) return 'failed: the machine is usable, its setup log says why'
    },
    async 'project-template'(rec, signal) {
      return builderSaves(rec, await saveTemplate(rec, {
        kind: 'project', project: rec.project!.id!, setupHash: rec.setupHash ?? null, superego: rec.superego ?? rec.superegoWanted!,
        ...(rec.checkout ? { checkout: rec.checkout } : {}), size: rec.size,
      }, signal))
    },
    // After every template is saved: it's the user's, for this machine and no other.
    async copies(rec) {
      const wanted = await deps.copied()
      if (!wanted.length) return 'nothing chosen'
      const { files, links, credentials } = await gather(wanted)
      for (const path of links) await log(rec, 'create', `left here, a link: ${path}`)
      for (const path of credentials) await log(rec, 'create', `left here, it may hold a credential: ${path}`)
      if (files.length) {
        await (await providerOf(rec.provider)).write(rec.boxId!, '.superego-cloud/copies.tgz', await archiveOf(files, deps.scratch))
        await exec(rec, scriptArgv('copies.sh'), { log: 'create' })
      }
      const left = links.length + credentials.length
      return `${files.length} file${files.length === 1 ? '' : 's'}${left ? `; ${left} left here, its log says which` : ''}`
    },
    // After whatever its project's setup brought, which wins. Nothing it's without stops the machine: said on its row.
    async github(rec, signal) {
      return await setUpGitHub(rec, signal) ? undefined : 'not done: its row says why'
    },
    async daemon(rec) {
      // What it was given is what it has: setup may have moved it.
      if (rec.project) {
        const { commit, base, branch = base } = rec.given!
        await exec(rec, scriptArgv('branch.sh', dirOf(rec), commit, branch, base, 'check'), { log: 'create' })
          .catch(() => { throw new Error(`the checkout is no longer on ${branch} at ${commit.slice(0, 7)}: .agents/setup moved it`) })
      }
      await exec(rec, scriptArgv('activate.sh'), { log: 'create', timeoutSeconds: 60 })
      if (rec.project?.id) {
        const record = (await deps.host.records()).find((r) => r.id === rec.project!.id)
        if (!record) throw new Error(`${rec.project.name} isn't a project here any more`)
        const params = (project: object) => Buffer.from(JSON.stringify({ project, path: `${rec.home}/${dirOf(rec)}` }))
        const whole = params(record)
        const { image: _, ...plain } = record as { id: string; image?: string }
        await (await providerOf(rec.provider)).write(rec.boxId!, '.superego-cloud/join.json', whole.length > JOIN_BYTES ? params(plain) : whole)
        await exec(rec, scriptArgv('join.sh'), { log: 'create' })
      }
    },
    // Once it's linked to, so what it runs may ask this computer (GitHub access), and before any thread starts there.
    async resume(rec, signal) {
      const until = Date.now() + t.linkMs
      while (stateOf(rec.id) !== 'connected') {
        // Asleep by itself since: it's run as it wakes.
        if (stateOf(rec.id) === 'asleep') return 'left to its next wake: it sleeps'
        if (Date.now() > until) { await log(rec, 'create', 'not linked to yet: .agents/resume can’t ask this computer for anything'); break }
        await sleep(t.pollMs, undefined, { signal })
      }
      await resume(rec)
    },
    async add(rec) {
      // The core's from here. Added before its id was written down (a stop between), it's found by what it's for.
      const its = (e: MachineEntry) => e.owner === deps.extension && (rec.start ? e.thread === rec.start : !e.thread && e.label === rec.name && !byLink(e.id))
      if (!entryOf(rec)) {
        const add = (async () => {
          // The core asks how it stands as it takes it, before it answers with its id: that waits for this.
          await null
          const link = deps.host.entries().find(its)?.id
            ?? await deps.host.add({ target: rec.target!, label: rec.label ?? rec.name, kind: kindOf(rec), ...(rec.start ? { thread: rec.start } : {}) })
          await change(rec.id, (r) => { r.link = link })
        })()
        adding.add(add)
        try { await add } finally { adding.delete(add) }
      }
    },
    async discard(rec) {
      const p = await providerOf(rec.provider)
      await destroy(rec, p)
    },
  }

  /** A machine as GitHub access goes by it: its own project, and those a kept one was given it for. */
  async function askingOf(rec: Rec): Promise<Asking> {
    const others = await Promise.all((rec.github ?? []).map(async (g) => ({ ...g, name: (await deps.project(g.project))?.name })))
    return {
      id: rec.id, name: nameOf(rec),
      projects: [...(rec.project ? [{ ...(rec.project.id ? { id: rec.project.id } : {}), name: rec.project.name, source: rec.project.source }] : []), ...others.flatMap((g) => g.name === undefined ? [] : [{ id: g.project, name: g.name, repository: g.repository }])],
    }
  }
  /** What an agent there is told of it, in its standing instructions (~/.agents/AGENTS.md): whether to push is still the user's word. */
  function lineOf(repositories: string[]) {
    return repositories.length
      ? `GitHub: Superego gives \`git push\` and \`gh\` on this VM access to ${repositories.join(' and ')}, through the user’s GitHub App (a pull request opened with it is by its bot; changes to workflow files are refused), unless a sign-in of its own is set up here, which is used then. Push or open a pull request only when asked to.`
      : 'GitHub: Superego’s GitHub access is off for this VM (the user can turn it on in the project’s settings, on their computer). The work here is brought to their computer when it’s done with. Push or open a pull request only when asked to.'
  }

  /** One at a time on each: a wake's own, and what's heard or changed meanwhile. */
  const settingUp = new Map<string, Promise<boolean>>()
  /** git and gh there set up to ask this computer, and its agents told whether they may: once, and again as what's said changes. Whether it's done. */
  function setUpGitHub(rec: Rec, signal: AbortSignal): Promise<boolean> {
    const now = (settingUp.get(rec.id) ?? Promise.resolve(true)).catch(() => {}).then(() => setUpGitHubNow(rec, signal))
    settingUp.set(rec.id, now)
    const over = () => { if (settingUp.get(rec.id) === now) settingUp.delete(rec.id) }
    now.then(over, over)
    return now
  }
  async function setUpGitHubNow(rec: Rec, signal: AbortSignal): Promise<boolean> {
    const helper = githubHelper()
    const repositories = await deps.github.tells(await askingOf(rec))
    const lines = [lineOf(repositories), lineOf([])]
    const args = [helper, ...lines, rec.project ? dirOf(rec) : '', ...repositories]
    const as = createHash('sha256').update([rec.superego, scriptArgv('github.sh')[2], ...args].join('\0')).digest('hex').slice(0, 16)
    // One given others' repositories may have a checkout of one made since: looked at each time.
    if (rec.githubAs === as && !(rec.github?.length && repositories.length)) return true
    try {
      const run = () => exec(rec, scriptArgv('github.sh', ...args), { log: 'create' }).then((ran) => ran.stdout.trim().split('\n'))
      let said = await run()
      if (said.includes('no-gh')) {
        const c = await long(rec, 'gh', scriptArgv('install-gh.sh'), { timeoutSeconds: 10 * 60, kind: 'gh', signal })
        if (c.state !== 'complete' || c.exitCode !== 0) throw new Error(`gh isn't installed (${c.state === 'complete' ? `exited ${c.exitCode}` : c.state})`)
        said = await run()
        if (said.includes('no-gh')) throw new Error('gh isn’t there, though it was installed')
      }
      await change(rec.id, (r) => {
        r.githubAs = as
        delete r.warnings.github
        if (said.includes('old') && repositories.length) r.warnings.github = 'GitHub access needs a newer Superego there: Update Superego, or start a new VM'
      })
      return true
    } catch (error) {
      if (signal.aborted) throw error
      console.error(`cloud-machines: git and gh on ${rec.name}: ${message(error)}`)
      await change(rec.id, (r) => { r.warnings.github = `git and gh there aren’t set up for GitHub: ${message(error)}` })
      return false
    }
  }
  /** Those that are up told what they may do now: what's switched on, or where the App is, changed. */
  function tellGitHub() {
    for (const rec of kept.machines) if (rec.purpose === 'machine' && rec.phase === 'ready' && stateOf(rec.id) === 'connected') later(rec.id, 'Setting up git and gh stopped', async () => { const now = find(rec.id); if (now && stateOf(rec.id) === 'connected') await setUpGitHub(now, deps.signal) })
  }
  /** What it was given of GitHub's is over. Said by github.ts when it can't be yet. */
  const letGo = (id: string) => deps.github.letGo(id).catch((error) => console.error(`cloud-machines: taking back GitHub access: ${message(error)}`))

  /** What a create asked for before came to: its Box, or null, that being gone again. A refusal now says nothing of then. */
  async function asked(rec: Rec, p: Provider): Promise<Box | null> {
    const made = await p.create(rec.creating!)
    await change(rec.id, (r) => { delete r.creating; r.creates = (r.creates ?? 0) + 1; if (made.state !== 'deleting') r.boxId = made.id })
    return made.state === 'deleting' ? null : made
  }

  /** Its Box as it is now, or null: there's no such Box, for certain. A key for another account can't see it, and says the same. */
  async function stands(rec: Rec, p: Provider): Promise<Box | null> {
    if (!rec.boxId) return null
    const b = await p.get(rec.boxId)
    if (b) return b
    const account = await p.account()
    if (rec.account !== account) throw new RpcError('other_account', `${p.name} doesn't show its Box to this API key: it's ${rec.account ? 'for another organization' : 'perhaps for another organization'}`)
    return null
  }

  /** Every Box there is of it, found by its label too, deleted: resolves once it's certain there's none, and none to come. */
  async function destroy(rec: Rec, p: Provider) {
    if (rec.creating) {
      await asked(rec, p).catch(async (error) => {
        // Refused, it may be there all the same: only an answer settles it, but one that's listed is it.
        const [there] = await p.list({ [RECORD_LABEL]: rec.id })
        if (!there) throw new Error(`it isn't known yet whether ${p.name} made a Box for it: ${plain(error)}`)
        await change(rec.id, (r) => { delete r.creating; r.boxId = there.id })
      })
    }
    const boxes = new Map((await p.list({ [RECORD_LABEL]: rec.id })).map((b) => [b.id, b]))
    const known = await stands(rec, p)
    if (known) boxes.set(known.id, known)
    for (const b of boxes.values()) await removeBox(p, b)
    const left = await p.list({ [RECORD_LABEL]: rec.id })
    if (left.length) throw new Error(`${p.name} still lists ${left.map((b) => b.name).join(', ')}`)
  }

  /**
   * A Box deleted. Cubicle refuses to for some minutes after a template was saved from it (it's still storing that):
   * asked again until it does, stopped meanwhile, as one that can't be deleted at all is.
   */
  async function removeBox(p: Provider, b: Pick<Box, 'id' | 'name'>) {
    for (let tries = 1; ; tries++) {
      try { return await p.remove(b.id) } catch (error) {
        if ((await p.get(b.id).catch(() => null))?.state === 'running') await p.pause(b.id).catch((e) => console.error(`cloud-machines: stopping ${b.name}: ${message(e)}`))
        if (!(error instanceof ProviderError) || error.status !== 409 || tries > t.removeTries) throw error
        await sleep(t.removeAgainMs, undefined, { signal: deps.signal })
      }
    }
  }

  /** Its record, and all that's kept of it here, gone. */
  async function drop(id: string) {
    unwatch(id)
    await letGo(id)
    for (const checkout of find(id)?.holds ?? []) {
      await letGoOf(deps.git, checkout, id).catch((error) => {
        console.error(`cloud-machines: what ${checkout} held for a machine that's gone: ${message(error)}`)
      })
    }
    kept.machines = kept.machines.filter((m) => m.id !== id)
    await save()
    await deps.logs.drop(id).catch((error) => console.error(`cloud-machines: removing its logs: ${message(error)}`))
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

  /** What an environment's variables are called; none without one, null when they can't be read. */
  async function keysOf(provider: string, environment: string | null): Promise<string[] | null> {
    if (!environment) return []
    return providerOf(provider).then((p) => p.environments()).then((all) => all.find((e) => e.name === environment)?.variables ?? null, () => null)
  }

  /** The models a new one will have, as far as that's known before it's made. */
  async function models(provider: string, environment: string | null, superego: string | null) {
    const [reports, keys] = await Promise.all([deps.models.read(), keysOf(provider, environment)])
    return modelsOf(reports, { provider, environment, superego, keys })
  }

  /** Whether a model can run there: a fresh machine has no sign-in of its own. Said on its row when not. */
  async function signedIn(rec: Rec) {
    if (!rec.link) return
    const catalog = await deps.host.call(rec.link, 'agent.models', {}).catch(() => undefined) as Reported['catalog'] | undefined
    if (!catalog) return
    // As it's new, before anyone signs in there by hand: what another made like it will have.
    if (!rec.reported) {
      const environment = rec.environment ?? null
      await change(rec.id, (r) => { r.reported = true })
      await deps.models.save(withReport(await deps.models.read(), { provider: rec.provider, environment, superego: rec.superego ?? rec.superegoWanted!, keys: await keysOf(rec.provider, environment), at: Date.now(), catalog }))
    }
    await change(rec.id, (r) => {
      if (catalog.models?.length) delete r.warnings.signin
      else r.warnings.signin = `No model signed in there: open Settings → Models & Providers with ${r.name} selected`
    })
  }

  /** One at a time: two machines made at once would each save the base, and count the same room. */
  async function saveTemplate(rec: Rec, next: Omit<Template, 'snapshot' | 'createdAt' | 'provider'>, signal: AbortSignal): Promise<string> {
    return exclusive('templates', async () => {
      const current = rec.purpose === 'machine' && next.kind === 'base' && kept.templates.some((x) => x.kind === 'base' && x.provider === rec.provider && x.superego === next.superego && sizeFits(x.size, rec.size))
      return current ? 'current' : saveOne(rec, { ...next, provider: rec.provider }, signal)
    })
  }
  async function saveOne(rec: Rec, next: Omit<Template, 'snapshot' | 'createdAt'>, signal: AbortSignal): Promise<string> {
    const p = await providerOf(rec.provider)
    const label = next.kind === 'base' ? 'Base template' : 'Project template'
    try {
      await exec(rec, scriptArgv('clean.sh'), { log: 'create' })
      const room = await makeRoom(p, kept.templates.filter((x) => x.provider === rec.provider), next)
      kept.templates = [...kept.templates.filter((x) => x.provider !== rec.provider), ...room.templates]
      await save()
      if (!room.room) {
        await change(rec.id, (r) => { r.warnings[`template-${next.kind}`] = `${label} not saved: ${room.why}` })
        return `not saved: ${room.why}`
      }
      const name = next.kind === 'base' ? `sgcm-base-${next.superego.slice(0, 7)}` : `sgcm-${slugOf(rec.project!.slug)}-${(next.setupHash ?? 'none').slice(0, 8)}`
      const snap = await p.snapshot(rec.boxId!, name.slice(0, 63), `${rec.boxId}-${next.kind}-template-${rec.attempt}`)
      // Kept as ours from the moment it exists, so it's never left uncounted.
      kept.templates.push({ ...next, snapshot: snap.id, createdAt: Date.now() })
      await save()
      await waitSnapshot(p, snap.id, signal)
      // It replaces its family's older ones.
      for (const old of kept.templates.filter((x) => x.snapshot !== snap.id && x.provider === rec.provider && sameFamily(x, next))) {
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

  /** Its steps, from the one it's at. Resolves as they're done, or one failed (`phase`), or `job` was given up. */
  async function pipeline(id: string, job?: JobHandle) {
    const controller = new AbortController()
    controllers.set(id, controller)
    if (job) jobs.set(id, job)
    const signal = AbortSignal.any([controller.signal, deps.signal, ...(job ? [job.signal] : [])])
    try {
      // Taken up again (a retry, a restart): its Box was paused after a failure, slept meanwhile, or is gone.
      const resumed = find(id)
      if (resumed?.boxId && resumed.step !== 'box' && resumed.step !== 'end' && resumed.phase === 'creating' && resumed.step !== 'discard' && !resumed.link) {
        try {
          const p = await providerOf(resumed.provider)
          const b = await stands(resumed, p)
          if (!b) await change(id, (r) => { r.step = 'box'; r.attempt++; r.steps = []; r.commands = {}; delete r.boxId; delete r.from; delete r.setup })
          else if (b.state !== 'running') await p.start(b.id)
        } catch (error) {
          await fail(id, resumed.step, error)
          return
        }
      }
      for (;;) {
        const rec = find(id)
        if (!rec || rec.phase !== 'creating' || signal.aborted) return
        const { step } = rec
        if (step === 'end') {
          if (rec.purpose === 'template') return drop(id)
          rec.phase = 'ready'
          rec.lastBusyAt = Date.now()
          delete rec.error
          watch(rec)
          await save()
          return
        }
        const skipped = skipOf(rec, step)
        if (skipped) {
          await change(id, (r) => { r.steps = [...r.steps.filter((s) => s.step !== step), { step, state: 'skipped', at: Date.now(), note: skipped }]; r.step = after(step) })
          continue
        }
        await change(id, (r) => { r.steps = [...r.steps.filter((s) => s.step !== step), { step, state: 'running', at: Date.now() }] })
        await log(rec, 'create', `==> ${STEP_WORDS[step]}`)
        job?.step(STEP_WORDS[step])
        try {
          const note = await steps[step](rec, signal)
          await change(id, (r) => {
            r.steps = [...r.steps.filter((s) => s.step !== step), { step, state: 'done', at: Date.now(), ...(note ? { note } : {}) }]
            r.step = after(step)
          })
        } catch (error) {
          if (signal.aborted) return
          await fail(id, step, error)
          return
        }
      }
    } finally {
      if (controllers.get(id) === controller) controllers.delete(id)
      if (jobs.get(id) === job) jobs.delete(id)
    }
  }

  /** A step failed: said, the Box paused so it bills nothing while the user picks Retry or Delete. */
  async function fail(id: string, step: Step, error: unknown) {
    const why = plain(error)
    console.error(`cloud-machines: ${STEP_WORDS[step].toLowerCase()} failed: ${why}`)
    const rec = find(id)
    if (rec) await log(rec, 'create', `!! ${STEP_WORDS[step]} failed: ${why}`)
    // Added already, it's the core's to stop.
    if (rec?.boxId && !rec.link) {
      try {
        const p = await providerOf(rec.provider)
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
    // One the core hasn't got can't be: what became of it is found by looking (`missed`).
    if (!rec.link || watches.has(rec.id) || rec.purpose !== 'machine' || !entryOf(rec)) return
    watches.set(rec.id, deps.host.watch(rec.link, (threads) => {
      heard(rec.id, threads).catch((error) => console.error(`cloud-machines: hearing ${rec.name}'s threads: ${message(error)}`))
    }))
  }
  function unwatch(id: string) {
    const stop = watches.get(id)
    watches.delete(id)
    try { stop?.() } catch (error) { console.error(`cloud-machines: ending a watch: ${message(error)}`) }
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
      if (threads.some((x) => x.status.state === 'working')) delete r.leaving
      for (const thread of threads) {
        // A lead's lane, this daemon's or another's.
        if (!thread.parentAt) continue
        if (thread.status.state === 'working') delete r.lanes[thread.id]
        else if (r.lanes[thread.id]?.activeAt !== thread.activeAt) r.lanes[thread.id] = { activeAt: thread.activeAt, seenAt: now, title: thread.title }
      }
      const listed = new Set(threads.map((x) => x.id))
      for (const lane of Object.keys(r.lanes)) if (!listed.has(lane)) delete r.lanes[lane]
    })
    // Asleep, these are the copies here: nothing there to keep awake, or to ask.
    if (stateOf(id) !== 'connected') { modelled.delete(id); return }
    if (!modelled.has(id)) { modelled.add(id); await signedIn(find(id)!); later(id, 'Setting up git and gh stopped', async () => { const now = find(id); if (now && stateOf(id) === 'connected') await setUpGitHub(now, deps.signal) }) }
    if (threads.some((x) => x.status.state === 'working')) await keepAwake(id)
    await checkLanes(id)
  }
  const stateOf = (id: string) => { const rec = find(id); return rec && entryOf(rec)?.state }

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
    if (rec.setup?.state === 'running') return 'its setup is running'
    if (rec.updating) return 'its Superego is being updated'
    if (archiving.has(rec.id)) return 'it is being archived'
    return undefined
  }

  async function keepAwake(id: string) {
    const rec = find(id)
    if (!rec?.boxId || rec.phase !== 'ready' || rec.commands['keep-awake'] || starting.has(id)) return
    starting.add(id)
    try {
      const p = await providerOf(rec.provider)
      const c = await p.run(rec.boxId, scriptArgv('keep-awake.sh', String(t.quietSeconds), String(t.keepAwakeEvery)), {
        timeoutSeconds: t.keepAwakeSeconds, key: `${rec.boxId}-keep-awake-${rec.keptAwake ?? 0}`,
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

  /**
   * Have the core put it to sleep, unless something this extension knows of holds it up (the core sees to threads that
   * work there itself). What isn't landed there is read first: it can't be asked once it sleeps.
   */
  async function sleepNow(id: string, by: 'idle' | 'user') {
    const not = (why: string) => { if (by === 'user') throw new RpcError('busy', `Not now: ${why}`) }
    const rec = must(id)
    const state = stateOf(id)
    if (rec.phase !== 'ready' || !rec.link || !isOwned(rec)) throw new RpcError('not_ready', `${nameOf(rec)} isn't ready`)
    if (state === 'asleep') return
    if (state !== 'connected') return not(state === 'waking' ? 'it is waking' : 'it isn’t connected')
    const why = holding(rec)
    if (why) return not(why)
    const since = Date.now()
    const work = await workOf(rec).catch((error) => { console.error(`cloud-machines: reading ${rec.name}'s work: ${message(error)}`); return undefined })
    if (work) await change(id, (r) => { r.work = work; r.readSince = since })
    // Someone in a terminal there over ssh (pausing drops their connection). Superego's own link has no terminal.
    if (work?.sessions) {
      // Said on its row: a terminal left open would keep it awake, and billing, with nothing to show for it.
      if (by === 'idle') await change(id, (r) => { r.warnings.session = 'Kept awake: someone is logged in there over ssh' })
      return not('someone is logged in there over ssh')
    }
    if (rec.warnings.session) await change(id, (r) => { delete r.warnings.session })
    try {
      await deps.host.sleep(rec.link)
    } catch (error) {
      if (!(error instanceof RpcError) || error.kind !== 'busy') throw error
      // Asked again once it has been idle as long again.
      await change(id, (r) => { r.lastBusyAt = Date.now(); delete r.readSince })
      return not(error.message)
    }
    await change(id, (r) => { delete r.warnings.sleep })
  }

  async function tick() {
    const now = Date.now()
    const span = Math.min(now - lastTick, t.tickMs * 2)
    lastTick = now
    if (!await load()) return
    if (deps.host.lacking()) return
    await own()
    // With no machine there's only what may have been left behind: looked for now and then.
    if (!kept.machines.length && !kept.left?.length && now - lookedAt < t.leftMs) return
    lookedAt = now
    await each('watching', 'What its threads do can’t be followed', kept.machines.filter((rec) => rec.phase === 'ready' && owning), (rec) => watch(rec))
    await Promise.all(Object.keys(PROVIDER_NAMES).map((id) => lookAt(id, span)))
    await each('provider', 'It can’t be looked at', kept.machines.filter((rec) => !(rec.provider in PROVIDER_NAMES)), (rec) => providerOf(rec.provider))
  }

  async function lookAt(id: string, span: number) {
    const now = Date.now()
    let p: Provider
    try { p = await providerOf(id) } catch { return }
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
    // Listed by this key: whose they are, for a machine made before that was written down.
    const account = await p.account().catch(() => undefined)
    await Promise.all([
      leftBehind(p, [...boxes.values()]).catch((error) => console.error(`cloud-machines: what was left behind: ${message(error)}`)),
      each('looking', 'Looking at how it stands failed', kept.machines.filter((m) => m.provider === id), (rec) => lookAtOne(rec, p, boxes, account, span)),
    ])
  }

  /** How many looks in a row found the core without a machine it had, its Box there all the same. */
  const missing = new Map<string, number>()

  /** One machine, against what its provider lists: `boxes`, by id. */
  async function lookAtOne(rec: Rec, p: Provider, boxes: Map<string, Box>, account: string | undefined, span: number) {
    const now = Date.now()
    await reconcile(rec, p, boxes)
    if (!rec.boxId || rec.phase === 'deleting') return
    const b = boxes.get(rec.boxId)
    // Not running, whoever stopped it: nothing there uses what it was given. As it wakes, this list may be from before.
    if (b?.state !== 'running' && !['connected', 'waking'].includes(stateOf(rec.id) ?? '')) await letGo(rec.id)
    if (!b) {
      if (rec.phase !== 'ready') return
      const there = await stands(rec, p).catch(() => undefined)
      if (there === undefined) return
      // Gone: the core finds out as it asks how it stands, and takes it off its list; then it's forgotten here too.
      if (!there && !entryOf(rec)) {
        // Unless it's being made again meanwhile (Try again), which goes on with its record.
        if (locks.has(rec.id)) return
        return exclusive(rec.id, async () => { if (find(rec.id)?.phase === 'ready' && !entryOf(rec)) await drop(rec.id) })
      }
      const words = there
        ? `${nameOf(rec)}'s Box no longer carries cloud-machines' label: left alone`
        : `${nameOf(rec)}'s Box is gone (deleted at ${p.name})`
      if (rec.warnings.gone === words) return
      await change(rec.id, (r) => { r.warnings.gone = words; if (!there) r.vanished = true })
      deps.problem(words)
      return
    }
    await change(rec.id, (r) => {
      // It stopped by itself: what it had then wasn't read.
      if (b.state === 'asleep' && stateOf(rec.id) === 'asleep') r.sleptAt ??= now
      if (b.state === 'running') r.cost.seconds += span / 1000
      r.expiresAt = b.expiresAt
      if (b.expiresAt) delete r.unsigned
      r.boxState = b.state
      r.account ??= account
      delete r.warnings.gone
      if (b.state === 'failed') r.warnings.boxfailed = `The Box failed${b.failure ? `: ${b.failure}` : ''}`
      else delete r.warnings.boxfailed
    })
    if (rec.phase !== 'ready') return
    if (isOwned(rec)) { missing.delete(rec.id); if (!rec.had) await change(rec.id, (r) => { r.had = true }) }
    // The core had it and hasn't now, though its Box is there: nobody's any more, so it's left behind, stopped and shown
    // as one. Not at the first look: it may be being added again.
    else if (owning && rec.had && !entryOf(rec) && !locks.get(rec.id)) {
      missing.set(rec.id, (missing.get(rec.id) ?? 0) + 1)
      if (missing.get(rec.id)! < 3) return
      missing.delete(rec.id)
      console.error(`cloud-machines: Superego no longer has ${rec.name}: its Box is left behind`)
      return drop(rec.id)
    }
    // Keep-awake: ended, it's let go; ended at its limit while work goes on, started again.
    const ka = rec.commands['keep-awake']
    if (ka) {
      const c = await p.command(rec.boxId, ka).catch(() => null)
      if (!c || ended(c.state)) {
        await change(rec.id, (r) => { delete r.commands['keep-awake']; r.keptAwake = (r.keptAwake ?? 0) + 1 })
        if (stateOf(rec.id) === 'connected' && seen.get(rec.id)?.threads?.some((x) => x.status.state === 'working')) await keepAwake(rec.id)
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
    await keepOn(rec)
    await warnExpiry(rec)
    if (!isOwned(rec) || stateOf(rec.id) !== 'connected') return
    const last = seen.get(rec.id)
    if (b.state === 'running' && last?.reachable && last.threads && now - rec.lastBusyAt >= (t.idleMs ?? deps.idleSeconds() * 1000)) {
      await sleepNow(rec.id, 'idle').catch(async (error) => {
        console.error(`cloud-machines: letting ${rec.name} sleep: ${message(error)}`)
        await change(rec.id, (r) => { r.warnings.sleep = `Couldn't let it sleep: ${plain(error)}` })
      })
    }
  }

  const stopping = new Set<string>()
  /**
   * A record nothing is at, against what the provider lists: the Box a create came to after its answer was lost is its
   * own from now; and one that failed, or was given up, doesn't run, whatever kept it from being stopped then.
   */
  async function reconcile(rec: Rec, p: Provider, boxes: Map<string, Box>) {
    if (controllers.has(rec.id)) return
    if (rec.creating && !rec.boxId) {
      const made = [...boxes.values()].find((b) => b.labels[RECORD_LABEL] === rec.id && b.state !== 'deleting')
      if (made) await change(rec.id, (r) => { delete r.creating; r.creates = (r.creates ?? 0) + 1; r.boxId = made.id; r.target = made.sshTarget ?? r.target; r.home = made.home })
    }
    const off = rec.phase === 'failed' || rec.phase === 'deleting'
    if (!off || rec.link || !rec.boxId || boxes.get(rec.boxId)?.state !== 'running' || stopping.has(rec.id)) return
    stopping.add(rec.id)
    // After whatever is under way with it, and only if it's still so by then.
    void exclusive(rec.id, async () => {
      const now = find(rec.id)
      if (!now || (now.phase !== 'failed' && now.phase !== 'deleting')) return
      await p.pause(now.boxId!)
      await change(rec.id, (r) => { delete r.warnings.billing })
    }).catch(async (error) => {
      console.error(`cloud-machines: stopping ${rec.name}: ${message(error)}`)
      await change(rec.id, (r) => { r.warnings.billing = `It failed, and still runs and may cost: ${plain(error)}` })
    }).finally(() => stopping.delete(rec.id))
  }

  /** Boxes with this extension's label that nothing here knows: stopped, so they cost nothing, and shown to be deleted. */
  async function leftBehind(p: Provider, boxes: Box[]) {
    const left = (kept.left ?? []).filter((x) => x.provider !== p.id)
    for (const b of boxes) {
      if (b.state === 'deleting' || kept.machines.some((m) => m.boxId === b.id || m.id === b.labels[RECORD_LABEL])) continue
      left.push({ provider: p.id, box: b.id, name: b.name, ...(b.state === 'running' ? { running: true as const } : {}) })
      if (b.state !== 'running') continue
      if (stopping.has(b.id)) continue
      stopping.add(b.id)
      console.error(`cloud-machines: ${b.name} is a Box nothing here has a record of: stopping it`)
      // Beside the rest: one that takes its time holds up no other.
      void p.pause(b.id).catch((error) => console.error(`cloud-machines: stopping ${b.name}: ${message(error)}`)).finally(() => stopping.delete(b.id))
    }
    if (JSON.stringify(left) === JSON.stringify(kept.left ?? [])) return
    kept.left = left
    await save()
  }

  async function removeLeft(boxId: string) {
    const left = kept.left?.find((x) => x.box === boxId)
    if (!left) throw new RpcError('not_found', 'No such Box left behind')
    await removeBox(await providerOf(left.provider), { id: left.box, name: left.name })
    kept.left = kept.left?.filter((x) => x.box !== boxId)
    await save()
  }

  /** Whether what's unlanded there was read since it last slept (else it's as unknown as it gets). */
  const workFresh = (rec: Rec) => Boolean(rec.work && (!rec.sleptAt || rec.work.at >= rec.sleptAt))

  /** A kept machine asleep for long, started and stopped again before its provider deletes it: it has as long again. */
  async function keepOn(rec: Rec) {
    const entry = entryOf(rec)
    if (!isOwned(rec) || entry!.thread || entry!.state !== 'asleep' || !rec.expiresAt) return
    const now = Date.now()
    if (rec.expiresAt - now > t.refreshMs || now - (rec.refreshedAt ?? 0) < t.refreshAgainMs) return
    await change(rec.id, (r) => { r.refreshedAt = now })
    try {
      await deps.host.refresh(rec.link!)
      // What it's deleted at now is said by the provider in its own time.
      await change(rec.id, (r) => { delete r.warnings.refresh; r.expiresAt = null })
    } catch (error) {
      const why = `Couldn't be started to put its deletion off: ${plain(error)}`
      console.error(`cloud-machines: ${rec.name}: ${why}`)
      await change(rec.id, (r) => { r.warnings.refresh = why })
    }
  }

  async function warnExpiry(rec: Rec) {
    const key = `expiry-${rec.expiresAt}`
    const fresh = workFresh(rec)
    const branches = rec.work?.branches.length ?? 0
    const dirty = rec.work?.dirty.length ?? 0
    // A project's machine with nothing to lose (read since it slept): no word. Anything unknown counts as something.
    const entry = entryOf(rec)
    const waiting = entry?.thread?.startsWith('start.') ? 'its thread hasn’t started yet' : rec.leaving ? 'it isn’t put away yet' : undefined
    // A kept one is started before that by itself (keepOn): only a word if it wasn't.
    const soon = entry && !entry.thread ? t.refreshMs - 12 * t.refreshAgainMs : t.expiryWarnMs
    const quiet = !waiting && (!rec.project || (fresh && !branches && !dirty))
    if (!rec.expiresAt || quiet || rec.expiresAt - Date.now() > soon) {
      if (rec.warnings.expiry) await change(rec.id, (r) => { delete r.warnings.expiry })
      return
    }
    const days = Math.max(0, Math.round((rec.expiresAt - Date.now()) / (24 * 3600_000)))
    const when = `${nameOf(rec)} is deleted ${days ? `in ${days} day${days === 1 ? '' : 's'}` : 'today'} unless it's woken`
    const words = waiting ? `${when}: ${waiting}` : fresh
      ? `${when}, with ${branches} unlanded branch${branches === 1 ? '' : 'es'} and ${dirty} uncommitted worktree${dirty === 1 ? '' : 's'}`
      : `${when}; what it has that isn't landed wasn't checked before it slept`
    await change(rec.id, (r) => { r.warnings.expiry = words })
    if (!rec.told?.includes(key)) {
      deps.problem(words)
      await change(rec.id, (r) => { r.told = [...(r.told ?? []), key] })
    }
  }

  // ---------------------------------------------------------------- what the core asks

  /** The record of a machine the core names: being added, it isn't written down yet. */
  async function named(link: string) {
    if (!byLink(link)) await Promise.allSettled(adding)
    const rec = byLink(link)
    if (!rec) throw new RpcError('not_found', `cloud-machines has no record of machine ${link}`)
    return rec
  }
  /** `work`, given up on as `signal` says: what became of it is found by looking. */
  async function until<T>(signal: AbortSignal | undefined, work: Promise<T>): Promise<T> {
    if (!signal) return work
    signal.throwIfAborted()
    let off = () => {}
    const aborted = new Promise<never>((_, reject) => {
      const stop = () => reject(signal.reason)
      signal.addEventListener('abort', stop, { once: true })
      off = () => signal.removeEventListener('abort', stop)
    })
    work.catch(() => {})
    try { return await Promise.race([work, aborted]) } finally { off() }
  }
  type Limit = { signal?: AbortSignal }

  const owner = {
    async look(link: string, { signal }: Limit = {}): Promise<MachineStands> {
      const rec = await until(signal, named(link))
      const p = await providerOf(rec.provider)
      const b = await until(signal, stands(rec, p))
      if (!b) return 'gone'
      if (b.state === 'running') return 'running'
      // One that failed is off as well: starting it is what there is to try.
      if (b.state === 'asleep' || b.state === 'pausing' || b.state === 'failed') return 'stopped'
      throw new Error(`${p.name} says it's ${b.state}`)
    },
    async start(link: string, { signal }: Limit = {}) {
      const rec = await named(link)
      const p = await providerOf(rec.provider)
      const b = await until(signal, stands(rec, p))
      if (!b) throw new RpcError('gone', `The VM is gone (deleted at ${p.name})`)
      if (b.state !== 'running') await until(signal, p.start(b.id).catch((error) => { throw new Error(plain(error)) }))
      if (rec.held) letSuperegoGo(rec)
      if (rec.stilled) {
        const ran = await until(signal, exec(rec, scriptArgv('revive.sh'), { log: 'create', env: { SUPEREGO_CLOUD_BOX: rec.boxId! } }))
        const failed = /^not started: (.+)$/m.exec(ran.stdout)?.[1]
        // Superego's back, so it's used again; what isn't is said, and tried again at the next start.
        if (failed) console.error(`cloud-machines: ${rec.name}: didn't start again: ${failed}`)
        await change(rec.id, (r) => {
          if (failed) r.warnings.services = `Stopped for the last look, and didn't start again: ${failed}`
          else { delete r.stilled; delete r.warnings.services }
        })
      }
      await change(rec.id, (r) => { r.lastBusyAt = Date.now(); r.boxState = 'running' })
    },
    async stop(link: string, { signal }: Limit = {}, pack?: Json) {
      const rec = await named(link)
      // Nothing of ours reaches for it once it's paused: Cubicle's gateway would start it.
      await packing.get(rec.id)
      // First: the machine may not stop, or its provider not say so.
      await until(signal, letGo(rec.id))
      const p = await providerOf(rec.provider)
      const at = Date.now()
      const b = await until(signal, stands(rec, p))
      const looked = Date.now()
      const same = pack !== undefined && b?.state === 'running' && await stillAs(rec, pack as Pack, signal)
      if (b && b.state !== 'asleep') {
        await until(signal, p.pause(b.id)).catch((error) => { if (rec.held) letSuperegoGo(rec); throw error })
      }
      // Longer, and Superego there was let go before it was paused, for all that's known.
      const sleep = same && Date.now() - looked < (HELD_SECONDS - 10) * 1000 ? await signOf(p, b!.id, signal) : undefined
      // What was read of its work as it was put to sleep is what it sleeps with; so it still is after a start and stop
      // in which nothing ran (`machines.refresh`).
      await change(rec.id, (r) => { r.sleptAt = r.readSince ?? r.sleptAt ?? at; delete r.readSince; r.boxState = 'asleep'; if (same && !sleep) r.unsigned = true })
      return sleep ? { sleep } : undefined
    },
    async started(link: string) {
      const rec = await named(link)
      await change(rec.id, (r) => { delete r.sleptAt })
      // What was switched on or off while it slept, before what runs there may need it. That it can't be keeps nothing else from running.
      await setUpGitHub(rec, deps.signal).catch((error) => { if (!deps.signal.aborted) return say(rec.id, 'github', `git and gh there aren’t set up for GitHub: ${message(error)}`) })
      await resume(rec)
      await signedIn(find(rec.id)!)
      const failed = find(rec.id)?.warnings.resume
      if (failed) throw new Error(failed)
    },
    async delete(link: string, { signal }: Limit = {}) {
      const rec = byLink(link)
      // Done already: its record goes last.
      if (!rec) return
      await until(signal, letGo(rec.id))
      await until(signal, (async () => { await destroy(rec, await providerOf(rec.provider)); await drop(rec.id) })())
    },
    async pack(at: MachineArchive, { signal }: { signal: AbortSignal }): Promise<Json | undefined> {
      const rec = await named(at.machine)
      if (rec.phase !== 'ready' || !rec.boxId || rec.unsigned) return undefined
      const work = (async () => {
        const every = !at.thread
        const there = await lookThere(rec, every, signal)
        if (rec.tooMuch === there.line) return undefined
        try {
          const pack = await packHome(vmOf(rec, signal), deps.git, {
            id: rec.id, every, signal, placeOf: (dir, inventory) => placeOf(rec, dir, inventory),
            holding: (checkout) => change(rec.id, (r) => { r.holds = [...new Set([...r.holds ?? [], checkout])] }),
          }, there)
          if (rec.tooMuch) await change(rec.id, (r) => { delete r.tooMuch })
          return pack as unknown as Json
        } catch (error) {
          // Its time ran out (not the user writing to it): it would again.
          if (signal.aborted && !deps.signal.aborted && (signal.reason as { kind?: string })?.kind === 'owner') await change(rec.id, (r) => { r.tooMuch = there.line })
          throw error
        }
      })()
      const over = work.then(() => {}, () => {})
      packing.set(rec.id, over)
      try { return await work } finally { if (packing.get(rec.id) === over) packing.delete(rec.id) }
    },
    /** When its Box would be deleted (`signIn`): Cubicle sets that anew at each pause, to the millisecond, and takes it off at each start. */
    async slept(link: string, { signal }: Limit = {}): Promise<string | undefined> {
      const rec = await until(signal, named(link))
      return signIn(await until(signal, stands(rec, await providerOf(rec.provider))))
    },
    async archive(at: MachineArchive, job: JobHandle) {
      const rec = await named(at.machine)
      archiving.add(rec.id)
      try {
        // Of a kept one, every project there is; the last look is of the same.
        await change(rec.id, (r) => { r.leaving = true; r.every = !at.thread; r.archive ??= { names: {}, brought: {} } })
        const pack = at.pack as unknown as Pack | undefined
        const vm = pack ? pack.every === !at.thread ? await packedVm(pack, deps.git, rec.id, (dir, inventory) => placeOf(rec, dir, inventory)) : undefined : vmOf(rec, job.signal)
        if (!vm) return 'start' as const
        return await bringHome(vm, deps.git, {
          id: rec.id, title: nameOf(rec), kept: !at.thread, placeOf: (dir, inventory) => placeOf(rec, dir, inventory), remembered: rec.archive!,
          save: (remembered) => change(rec.id, (r) => { r.archive = remembered }),
        }, job)
      } catch (error) {
        if (error instanceof NeedsVm) return 'start' as const
        throw error
      } finally {
        archiving.delete(rec.id)
      }
    },
    async print(link: string, { last }: { last: boolean }, { signal }: Limit = {}) {
      const rec = await named(link)
      if (last) {
        // Written down before anything is stopped: a start brings it back, whatever becomes of this.
        await change(rec.id, (r) => { r.stilled = true })
        await until(signal, exec(rec, scriptArgv('quiet.sh'), { log: 'create', says: true, env: { SUPEREGO_CLOUD_BOX: rec.boxId! } }).catch((error) => { throw new Error(`what runs there couldn't be stopped: ${message(error)}`) }))
      }
      return printOf(await until(signal, inventory(rec, signal)))
    },
    async asked(link: string, { name, params }: { name: string; params?: Json }, { signal }: { signal: AbortSignal }): Promise<Json> {
      if (name !== QUESTION) throw new RpcError('unknown', `Cloud machines doesn’t answer ${name}`)
      const rec = byLink(link)
      // One that's made, but for its first .agents/resume, may ask.
      if (!rec || !(rec.phase === 'ready' || (rec.phase === 'creating' && rec.step === 'resume'))) throw new RpcError('off', 'This VM isn’t one that’s ready here.')
      return deps.github.asked(await askingOf(rec), params, signal)
    },
  } satisfies MachineOwner

  /** What's there, now: its own project's repository; of a kept one that's leaving, every project's, as that list is now too. */
  const inventory = async (rec: Rec, signal?: AbortSignal) => (await lookThere(rec, rec.every ?? false, signal)).inventory
  const inventoryArgs = (rec: Rec, every: boolean) => [...(every ? ['--projects'] : []), ...(rec.project ? [dirOf(rec)] : [])]
  /** `line`: the hash of what it said, as it said it (box/still.py compares it with what's there then). */
  async function lookThere(rec: Rec, every: boolean, signal?: AbortSignal): Promise<{ inventory: Inventory; line: string }> {
    const args = inventoryArgs(rec, every)
    if (!args.length) return { inventory: { repos: [] }, line: createHash('sha256').update('{"repos": []}').digest('hex') }
    const line = (await read(rec, 'looking at what’s there', scriptArgv('inventory.py', ...args), 10 * 60, signal)).trim()
    const said = JSON.parse(line) as Inventory | { error: string }
    if ('error' in said) throw new Error(said.error)
    return { inventory: said, line: createHash('sha256').update(line).digest('hex') }
  }
  const vmOf = (rec: Rec, signal: AbortSignal): Vm => ({
    inventory: () => inventory(rec, signal),
    handOver: async (plan: HandOver) => {
      await (await providerOf(rec.provider)).write(rec.boxId!, '.superego-cloud/hand-over.json', Buffer.from(JSON.stringify(plan)))
      const said = JSON.parse(await read(rec, 'committing there', scriptArgv('hand-over.py'), 10 * 60, signal)) as Awaited<ReturnType<Vm['handOver']>> | { error: string }
      if ('error' in said) throw new Error(said.error)
      return said
    },
    source: (dir) => ({ url: deps.host.gitUrl(box(rec), dir) }),
  })

  /**
   * Whether all there is as it was packed, with nothing running that could change it: Superego there is held still for it
   * until it's paused. One that can't be told isn't: it sleeps all the same, and is woken to be put away.
   */
  async function stillAs(rec: Rec, pack: Pack, signal?: AbortSignal): Promise<boolean> {
    await until(signal, lettingGo.get(rec.id) ?? Promise.resolve())
    // Written down first: whatever becomes of this, it's let go as it's started.
    await change(rec.id, (r) => { r.held = true })
    try {
      const said = (await until(signal, exec(rec, scriptArgv('still.py', pack.line, String(HELD_SECONDS), ...inventoryArgs(rec, pack.every)), { timeoutSeconds: 45 }))).stdout.trim()
      if (said === 'same') return true
      await change(rec.id, (r) => { delete r.held })
      await log(rec, 'create', `Asleep, and to be woken before it's put away: ${said === 'other' ? 'something changed there as it went to sleep' : said.replace(/^busy: /, 'still running there: ')}`)
    } catch (error) {
      if (signal?.aborted) throw error
      console.error(`cloud-machines: a last look at ${rec.name} as it goes to sleep: ${message(error)}`)
    }
    return false
  }
  const lettingGo = new Map<string, Promise<void>>()
  /** Superego there is let go by itself within a moment of waking: this is for when it wasn't. Nobody waits for it, but the next look. */
  function letSuperegoGo(rec: Rec) {
    const going = (async () => {
      try {
        await exec(rec, scriptArgv('still.py', 'let-go'))
        await change(rec.id, (r) => { delete r.held })
      } catch (error) { if (!deps.signal.aborted) console.error(`cloud-machines: letting Superego on ${rec.name} go on: ${message(error)}`) }
    })().finally(() => { if (lettingGo.get(rec.id) === going) lettingGo.delete(rec.id) })
    lettingGo.set(rec.id, going)
  }
  /**
   * The sign of the sleep a Box is in, if it's in one, checked live for every way in: started by the API, ssh through the
   * gateway or a preview, and paused by us or its idle timer, it's another. A snapshot put back while it's paused leaves
   * `expiresAt` as it was, with another disk under it, but never its memory.
   */
  const signIn = (b: Box | null) => b?.state === 'asleep' && b.memorySaved && !b.failure && b.expiresAt ? String(b.expiresAt) : undefined
  /** Of the pause that has just been: shown within a second or so, and sooner than it could be started and paused again. */
  async function signOf(p: Provider, id: string, signal?: AbortSignal): Promise<string | undefined> {
    const end = Date.now() + t.signMs
    for (;;) {
      const b = await until(signal, p.get(id)).catch((error) => { if (signal?.aborted) throw error; return undefined })
      if (b !== undefined && b?.state !== 'asleep') return undefined
      const sign = signIn(b ?? null)
      if (sign || Date.now() > end) return sign
      await sleep(Math.min(t.pollMs, 250), undefined, signal ? { signal } : {})
    }
  }

  /** What a repository there is, and the checkout here that takes its commits: where it came from, else its project's folder. */
  async function placeOf(rec: Rec, dir: string, { projects }: Inventory): Promise<Place> {
    const checkoutOf = async (candidates: (string | undefined)[]) => {
      for (const at of candidates) if (at && await deps.git.run(at, ['rev-parse', '--git-dir']).then(() => true, () => false)) return at
      return undefined
    }
    if (rec.project && dir === dirOf(rec)) {
      const checkout = await checkoutOf([rec.project.source, ...(rec.project.id ? (await deps.project(rec.project.id))?.paths ?? [] : [])])
      return { dir, name: rec.project.name, ...(checkout ? { checkout } : {}), ...(rec.given?.branch ? { own: rec.given.branch } : {}), ...(rec.given ? { from: rec.given.commit } : {}) }
    }
    const project = projects?.find((p) => p.paths.some((path) => path === dir || path === `${rec.home}/${dir}`))
    const checkout = await checkoutOf(project ? (await deps.project(project.id))?.paths ?? [] : [])
    return { dir, name: project?.name ?? dir, ...(checkout ? { checkout } : {}) }
  }

  /**
   * Say how these machines are run, once; with those added before there was a way to say so, each checked first: its
   * line is the one written down, and its Box carries this extension's label and its record's. While the provider can't
   * be asked at all (it doesn't answer, there's no key) that's waited for: it can be said only once. One that can't be
   * checked while the others can waits for no one: it's left out, saying why, and tried again as Superego next starts.
   */
  let taking: Promise<void> | undefined
  const own = () => owning ? Promise.resolve() : taking ??= takeOver().finally(() => { taking = undefined })
  async function takeOver() {
    const before = kept.machines.filter((rec) => { const entry = entryOf(rec); return entry && !entry.owner && rec.target && rec.provider in PROVIDER_NAMES })
    const wait = (error: unknown) => {
      const why = `The machines you have aren't taken over yet: ${plain(error)}`
      if (notOwning !== why) { notOwning = why; console.error(`cloud-machines: ${why}`); publish() }
    }
    const claim: { id: string; target: string; kind: MachineKind }[] = []
    try {
      for (const id of new Set(before.map((rec) => rec.provider))) {
        const p = await providerOf(id)
        const boxes = new Map((await p.list({})).map((b) => [b.id, b]))
        await Promise.all(before.filter((rec) => rec.provider === id).map(async (rec) => {
          const link = entryOf(rec)?.id
          if (link && rec.boxId && boxes.get(rec.boxId)?.labels[RECORD_LABEL] === rec.id) { claim.push({ id: link, target: rec.target!, kind: kindOf(rec) }); return }
          // Not one that carries its labels: what there is of it, if that can be said.
          let why = `${p.name} has no such Box`
          let there: Box | null | undefined = null
          try {
            // Whose account it's in known, a key for another one isn't taken for its being gone.
            there = rec.account ? await stands(rec, p) : rec.boxId ? await p.get(rec.boxId) : null
            if (there) why = 'its Box doesn’t carry its label'
          } catch (error) { there = undefined; why = `${plain(error)}. It's tried again as Superego next starts` }
          await say(rec.id, 'claim', `${nameOf(rec)} isn't taken over: ${why}`)
          if (there === null) rec.vanished = true
        }))
      }
    } catch (error) { return wait(error) }
    // In the order they were made, however soon each was checked.
    claim.sort((a, b) => kept.machines.findIndex((m) => m.link === a.id) - kept.machines.findIndex((m) => m.link === b.id))
    try { deps.host.own(owner, claim) } catch (error) {
      // Said once already, by a try that failed after: it's as said.
      if (!/already says how/.test(message(error))) return wait(error)
      console.error(`cloud-machines: saying how its machines are run: ${message(error)}`)
    }
    owning = true
    try { deps.owned() } catch (error) { deps.problem(`offering New cloud VM: ${message(error)}`) }
    await each('watching', 'What its threads do can’t be followed', kept.machines.filter((rec) => rec.phase === 'ready'), (rec) => watch(rec))
    publish()
  }

  /** What a start gets ready, by its id: made, or taken up from where it was (a restart, Try again). */
  async function prepare(providerId: string, start: PlaceStart, choice: Omit<NewMachine, 'provider' | 'name'>, job: JobHandle): Promise<{ machine: string; cwd: string }> {
    const id = idOf(start.id)
    return exclusive(id, async () => {
      if (!find(id)) {
        if (!start.from) throw new Error(`${start.cwd} isn't a git repository with a commit`)
        const source = await deps.git.run(start.cwd, ['rev-parse', '--show-toplevel'])
        const sub = await deps.git.run(start.cwd, ['rev-parse', '--show-prefix'])
        const project = start.project ? await deps.project(start.project) : undefined
        const name = project?.name ?? source.split('/').pop()!
        await record({
          id, start: start.id, label: start.title, provider: providerId, name: `${slugOf(start.title)}-${random()}`, purpose: 'machine', size: choice.size,
          ...(choice.environment ? { environment: choice.environment } : {}), saveTemplate: Boolean(choice.saveTemplate),
          project: { ...(project ? { id: project.id } : {}), name, slug: slugOf(name), source },
          given: { commit: start.from.commit, base: start.from.branch ?? start.branch ?? 'main', ...(start.branch ? { branch: start.branch } : {}), ...(sub ? { sub: sub.replace(/\/$/, '') } : {}) },
        })
      } else if (find(id)!.phase === 'failed') await again(id)
      // Ready before, and off the core's list since: its Box went (made again), or it's to be added again.
      else if (find(id)!.phase === 'ready' && !entryOf(find(id)!)) {
        unwatch(id)
        await change(id, (r) => { r.phase = 'creating'; r.step = 'add'; delete r.link })
      }
      if (find(id)!.phase === 'creating') await pipeline(id, job)
      job.signal.throwIfAborted()
      deps.signal.throwIfAborted()
      const rec = find(id)!
      if (rec.phase !== 'ready') throw new Error(rec.error ?? 'It was stopped')
      return { machine: rec.link!, cwd: [rec.home, dirOf(rec), rec.given?.sub].filter(Boolean).join('/') }
    })
  }

  /** A start given up: whatever was made for it, gone for certain. Its record stays until then, to be asked about again. */
  async function discard(providerId: string, start: string) {
    const id = idOf(start)
    controllers.get(id)?.abort()
    await exclusive(id, async () => {
      const rec = find(id)
      if (!rec) {
        // None was ever written down, and nothing is made before one is: but what carries its label is its.
        const p = await providerOf(providerId).catch(() => undefined)
        for (const b of await p?.list({ [RECORD_LABEL]: id }) ?? []) await removeBox(p!, b)
        return
      }
      await erase(rec)
    })
  }

  /** Deleted for good, its record last; what's in the way is said on its row. */
  async function erase(rec: Rec) {
    await change(rec.id, (r) => { r.phase = 'deleting'; delete r.error })
    try {
      await destroy(rec, await providerOf(rec.provider))
      await drop(rec.id)
    } catch (error) {
      await change(rec.id, (r) => { r.error = `Not deleted yet: ${plain(error)}` })
      throw error
    }
  }

  // ---------------------------------------------------------------- what the window sees

  /** What the user calls it: as the core has it once it's added (its thread's title, a kept one's name). */
  const nameOf = (rec: Rec) => entryOf(rec)?.label ?? rec.label ?? rec.name

  function shownOf(rec: Rec): Shown {
    if (rec.purpose === 'template') return rec.phase === 'failed' ? 'failed' : 'template'
    if (rec.phase === 'deleting') return 'deleting'
    if (rec.phase === 'failed') return 'failed'
    if (rec.phase === 'creating') return rec.step === 'setup' ? 'setting up' : 'creating'
    const entry = entryOf(rec)
    if (entry?.state === 'waking') return 'waking'
    if (rec.updating) return 'updating'
    // As the provider last said, where that's something other than awake or asleep.
    if (rec.boxState === 'failed') return 'failed'
    if (rec.boxState === 'deleting') return 'deleting'
    if (rec.boxState === 'unknown') return 'unknown'
    if (rec.setup?.state === 'running') return 'setting up'
    if (entry?.state === 'asleep') return 'asleep'
    if (rec.setup?.state === 'failed') return 'setup failed'
    return 'awake'
  }

  function overview(): Omit<Overview, 'configured'> {
    const said = deps.host.lacking() ?? (!owning && kept.machines.some((m) => m.link) ? notOwning : problem)
    const rate = (size: string) => deps.sizes.find((s) => s.id === size)?.dollarsPerHour ?? 0
    const viewOf = (rec: Rec): MachineView => ({
      id: rec.id, name: nameOf(rec), shown: shownOf(rec), size: rec.size,
      ...(rec.project ? { project: { ...(rec.project.id ? { id: rec.project.id } : {}), name: rec.project.name } } : {}),
      ...(rec.environment ? { environment: rec.environment } : {}),
      ...(rec.link ? { link: rec.link } : {}),
      steps: STEPS.flatMap((step) => rec.steps.filter((s) => s.step === step)),
      ...(rec.error ? { error: rec.error } : {}),
      warnings: [...Object.values(rec.warnings), ...(entryOf(rec)?.sleep?.problem ? [entryOf(rec)!.sleep!.problem!] : [])],
      provider: rec.provider, ...(isOwned(rec) ? { owned: true } : {}), ...(!isOwned(rec) && !rec.start && (isUnused(rec) || rec.vanished) ? { removable: true } : {}),
      ...(entryOf(rec) ? (entryOf(rec)!.thread ? { thread: entryOf(rec)!.thread } : {}) : rec.start ? { thread: rec.start } : {}),
      cost: rec.cost.seconds / 3600 * rate(rec.size),
      ...(rec.setup ? { setup: { state: rec.setup.state, at: rec.setup.at, ...(rec.setup.code !== undefined ? { code: rec.setup.code } : {}), ...(rec.setup.state === 'failed' && rec.warnings.setup ? { said: rec.warnings.setup } : {}) } } : {}),
      ...(rec.work ? { work: rec.work } : {}),
      ...(rec.expiresAt !== undefined ? { expiresAt: rec.expiresAt } : {}),
      ...(rec.purpose === 'template' ? { template: true } : {}),
      // What Retry does: the step that failed again, or (a machine whose Box failed or couldn't start) a wake.
      ...(rec.phase === 'failed' && !rec.start ? { retry: 'create' as const } : rec.phase === 'ready' && rec.boxState === 'failed' ? { retry: 'wake' as const } : {}),
      workFresh: workFresh(rec),
    })
    // One that can't be shown as it stands is there all the same, saying so.
    const machines = kept.machines.map((rec): MachineView => {
      try { return viewOf(rec) } catch (error) {
        console.error(`cloud-machines: showing ${rec.id}: ${message(error)}`)
        return { id: rec.id, name: String(rec.name), shown: 'unknown', size: String(rec.size), steps: [], provider: String(rec.provider), cost: 0, warnings: [`Its record can't be read: ${message(error)}`] }
      }
    })
    return {
      machines,
      templates: kept.templates.map((x) => ({
        snapshot: x.snapshot, provider: x.provider, kind: x.kind, size: x.size, createdAt: x.createdAt, state: 'complete',
        ...(x.project ? { project: x.project } : {}),
      })),
      ...(kept.left?.length ? { left: kept.left } : {}),
      ...(said ? { problem: said } : {}),
    }
  }

  // ---------------------------------------------------------------- the user's actions

  async function create(input: NewMachine & { purpose?: Rec['purpose'] }) {
    const lacking = deps.host.lacking() ?? (owning ? undefined : notOwning)
    if (lacking) throw new RpcError('not_ready', lacking)
    if (input.name !== undefined && !NAME.test(input.name)) throw new RpcError('invalid_params', 'A name is lowercase letters, digits and dashes')
    const provider = input.provider ?? 'cubicle'
    await deps.provider(provider)
    let project: Rec['project']
    let given: Rec['given']
    if (input.project) {
      const p = await deps.project(input.project)
      if (!p) throw new RpcError('not_found', `No project ${input.project}`)
      const source = p.paths[0]
      if (!source) throw new RpcError('no_checkout', `${p.name} has no folder on this machine`)
      const head = await headOf(deps.git, source).catch(() => { throw new RpcError('no_checkout', `${p.name} isn't a git checkout with a commit here (${source})`) })
      project = { id: p.id, name: p.name, slug: slugOf(p.name), source }
      given = { commit: head.commit, base: head.branch ?? 'main' }
    }
    const purpose = input.purpose ?? 'machine'
    const name = input.name ?? (purpose === 'template' ? `sgcm-template-${random()}` : `${project?.slug ?? 'superego'}-${random()}`)
    const id = `cm-${Date.now().toString(36)}${random()}`
    await record({
      id, name, provider, size: input.size, purpose, saveTemplate: Boolean(input.saveTemplate),
      ...(input.environment ? { environment: input.environment } : {}), ...(project ? { project } : {}), ...(given ? { given } : {}),
    })
    later(id, 'Making it stopped', () => pipeline(id))
    return { id, name }
  }

  /** A new machine's record, on disk before anything of it is asked for. */
  async function record(of: Pick<Rec, 'id' | 'name' | 'provider' | 'size' | 'purpose' | 'saveTemplate'> & Partial<Rec>) {
    const sizes = deps.sizes.map((s) => s.id)
    if (!sizes.includes(of.size)) throw new RpcError('invalid_params', `No size ${of.size}: ${sizes.join(', ')}`)
    const source = await deps.superegoSource()
    if (of.environment) kept.environments = { ...kept.environments, [of.provider]: of.environment }
    kept.machines.push({
      createdAt: Date.now(), phase: 'creating', step: 'box', steps: [], attempt: 0,
      superegoWanted: source.commit, superegoSource: source.dir, superegoName: `${source.name}${source.warning ? `; ${source.warning}` : ''}`,
      commands: {}, warnings: {}, lastBusyAt: Date.now(), lanes: {}, cost: { seconds: 0 }, ...of,
    })
    await save()
  }

  /** Its failed step to be run again, from its start: a command of it that ended isn't followed again. */
  const again = (id: string) => change(id, (r) => {
    r.phase = 'creating'
    r.attempt++
    delete r.error
    delete r.commands[r.step]
  })

  async function retry(id: string) {
    const rec = must(id)
    if (rec.phase !== 'failed') throw new RpcError('not_failed', `${nameOf(rec)} hasn't failed`)
    if (rec.start) throw new RpcError('a_start', 'Try again in its thread')
    await again(id)
    later(id, 'Making it stopped', () => pipeline(id))
    return { id }
  }

  /** Whether nothing was ever done there: a builder, or one that never got to be a machine. Any other has work to bring home. */
  const isUnused = (rec: Rec) => rec.purpose === 'template' || (!rec.link && !rec.start && rec.phase !== 'ready')

  /** One nothing was done on; the core puts away the rest (`machine.delete`), once it's taken over: never deleted as it is. */
  async function remove(id: string) {
    const rec = must(id)
    if (isOwned(rec)) throw new RpcError('owned', `${nameOf(rec)} is deleted by Superego, once what it has is home`)
    if (rec.start) throw new RpcError('a_start', 'Cancel it in its thread')
    if (!isUnused(rec)) {
      const there = await providerOf(rec.provider).then((p) => rec.boxId ? p.get(rec.boxId) : null).catch(() => undefined)
      if (there !== null) throw new RpcError('not_ready', rec.warnings.claim ?? `${nameOf(rec)} isn't taken over yet, so what it has can't be brought home first. ${notOwning}`)
      // The provider has no such Box to show: its line and its record go, and nothing there is touched (one that's in
      // another account is found left behind, once that's asked).
      if (rec.link && entryOf(rec)) await deps.host.remove(rec.link)
      return drop(id)
    }
    controllers.get(id)?.abort()
    return exclusive(id, () => erase(rec))
  }

  /** A kept one's Superego made the newest (or the checkout's), its daemon started again on it: while nothing works there. */
  async function update(id: string) {
    const rec = must(id)
    if (rec.phase !== 'ready' || !rec.boxId || stateOf(id) !== 'connected') throw new RpcError('asleep', `${nameOf(rec)} isn't up: wake it first`)
    if (rec.updating) throw new RpcError('busy', 'It is being updated')
    const why = holding(rec)
    if (why) throw new RpcError('busy', `Not now: ${why}`)
    const source = await deps.superegoSource()
    if (source.commit === rec.superego) return { id, name: source.name, current: true }
    await change(id, (r) => { r.updating = true; delete r.warnings.update })
    later(id, 'Updating its Superego stopped', async () => {
      try {
        await push(deps.git, source.dir, deps.host.gitUrl(box(rec), SUPEREGO_DIR), source.commit, 'refs/heads/main')
        const c = await long(find(id)!, `update-${rec.updates ?? 0}`, scriptArgv('update-superego.sh'), { timeoutSeconds: 30 * 60, kind: 'superego', signal: deps.signal })
        if (c.state !== 'complete' || c.exitCode !== 0) throw failedCommand(c)
        await change(id, (r) => { r.superego = source.commit; r.superegoName = source.name })
        await setUpGitHub(find(id)!, deps.signal)
      } catch (error) {
        if (deps.signal.aborted) return
        console.error(`cloud-machines: updating ${rec.name}: ${message(error)}`)
        await change(id, (r) => { r.warnings.update = `Superego wasn't updated: ${message(error)}` })
      } finally {
        await change(id, (r) => { delete r.updating; r.updates = (r.updates ?? 0) + 1 })
      }
    })
    return { id, name: source.name, current: false }
  }

  /** Its setup run (or followed) on it as it is; one that couldn't be is said, and isn't running any more. */
  async function setupAgain(id: string) {
    try {
      await runSetup(find(id)!, deps.signal, false)
      // It may have brought a sign-in or an ssh of its own, or taken one away.
      await change(id, (r) => { delete r.githubAs })
      await setUpGitHub(find(id)!, deps.signal)
    } catch (error) {
      if (deps.signal.aborted) return
      console.error(`cloud-machines: setup: ${message(error)}`)
      await change(id, (r) => { r.setup = { state: 'failed', at: Date.now(), code: null }; r.warnings.setup = `Setup didn't run: ${message(error)}` })
    }
  }

  async function rerunSetup(id: string) {
    const rec = must(id)
    if (!rec.project) throw new RpcError('no_project', `${nameOf(rec)} has no project to set up`)
    if (rec.phase !== 'ready' || !rec.boxId) throw new RpcError('not_ready', `${rec.name} isn't ready`)
    const p = await providerOf(rec.provider)
    const b = await p.get(rec.boxId)
    if (!b) throw new RpcError('gone', `${rec.name}'s Box is gone`)
    if (b.labels[LABEL] !== deps.machineId) throw new RpcError('not_ours', `${b.name} isn't a Box this machine's cloud-machines made: left alone`)
    if (stateOf(id) !== 'connected') throw new RpcError('asleep', `${nameOf(rec)} isn't up: wake it first`)
    later(id, 'Running its setup stopped', () => setupAgain(id))
    return { id }
  }

  /** A template made again now, on a small builder Box (a template's clones are never smaller), deleted after. */
  async function rebuild(projectId: string | undefined, choice: { saveTemplate?: boolean; environment?: string | null }) {
    if (projectId && !choice.saveTemplate) throw new RpcError('not_opted_in', 'This project doesn’t save a template: turn that on first')
    return create({ size: 'small', ...(projectId ? { project: projectId } : {}), ...(choice.environment ? { environment: choice.environment } : {}), saveTemplate: true, purpose: 'template' })
  }

  /** A record as this version has them, whatever it's missing: nothing after asks whether a part of it is there. */
  function whole(from: Rec): Rec {
    const { next, ...rec } = from as Rec & { next?: number }
    return {
      ...rec,
      id: rec.id, name: rec.name ?? rec.id, size: rec.size ?? 'small', purpose: rec.purpose ?? 'machine', provider: rec.provider ?? 'cubicle', phase: rec.phase ?? 'ready',
      // Its first resume came before it was added, once.
      step: rec.step === 'resume' && !rec.link && rec.purpose !== 'template' ? 'add' : rec.step ?? stepBefore(next),
      steps: rec.steps ?? [], warnings: rec.warnings ?? {}, commands: rec.commands ?? {}, lanes: rec.lanes ?? {}, cost: rec.cost ?? { seconds: 0 },
      attempt: rec.attempt ?? 0, createdAt: rec.createdAt ?? 0, lastBusyAt: rec.lastBusyAt ?? 0, saveTemplate: rec.saveTemplate ?? false,
    }
  }

  /**
   * Its state, read once: until it is, nothing here knows which machines there are, so nothing is looked at (each would
   * be taken for left behind) and nothing is written. False: not yet, said; it's read again at the next look.
   */
  async function load() {
    if (started) return true
    try {
      const read = await deps.file.read()
      if (started) return true
      kept = {
        ...read,
        machines: read.machines.filter((m) => m && typeof m === 'object' && typeof m.id === 'string').map(whole),
        templates: read.templates.filter((x) => x && typeof x === 'object' && typeof x.snapshot === 'string').map((x) => ({ ...x, provider: x.provider ?? 'cubicle' })),
      }
      started = true
      problem = undefined
    } catch (error) {
      const why = `Its machines can't be read: ${message(error)}`
      if (problem !== why) { problem = why; console.error(`cloud-machines: ${why}`); publish() }
      return false
    }
    await each('taking-up', 'It wasn’t taken up from where it was', kept.machines, async (rec) => {
      // Cut short by the daemon stopping: the command goes on there, and says no more here.
      if (rec.updating) { delete rec.updating; rec.warnings.update = 'Superego’s update was cut short here: update it again' }
      if (rec.phase === 'ready' || !rec.project || rec.given) return
      // What it was given, if it was already; else what the folder has now.
      const head = rec.checkout ? { commit: rec.checkout, branch: rec.branch } : await headOf(deps.git, rec.project.source).catch(() => undefined)
      if (head) rec.given = { commit: head.commit, base: head.branch ?? 'main' }
    })
    for (const rec of kept.machines) takeUp(rec)
    publish()
    return true
  }

  /** What was under way with one as the daemon stopped goes on. */
  function takeUp(rec: Rec) {
    // A start's is taken up as the core asks for it again, or given up as it says so.
    if (rec.start && rec.phase !== 'ready') return
    if (rec.phase === 'creating') later(rec.id, 'Making it stopped', () => pipeline(rec.id))
    else if (rec.phase === 'deleting') later(rec.id, 'Deleting it stopped', () => erase(rec).catch((error) => console.error(`cloud-machines: deleting ${rec.name}: ${message(error)}`)))
    else if (rec.phase === 'ready' && rec.setup?.state === 'running' && !rec.setup.inCreation) later(rec.id, 'Following its setup stopped', () => setupAgain(rec.id))
  }

  /** Looks now, and again and again, whatever becomes of any one: the next look is never waited for by the last. */
  async function start() {
    const again = () => tick().catch((error) => console.error(`cloud-machines: ${message(error)}`))
    const timer = setInterval(() => { void again() }, t.tickMs)
    timer.unref?.()
    deps.signal.addEventListener('abort', () => {
      clearInterval(timer)
      for (const id of [...watches.keys()]) unwatch(id)
    }, { once: true })
    await again()
  }

  async function applyIdle() {
    for (const rec of kept.machines) {
      if (!rec.boxId || rec.phase === 'deleting') continue
      await providerOf(rec.provider).then((p) => p.setIdle(rec.boxId!, deps.idleSeconds())).catch((error) => console.error(`cloud-machines: idle timer of ${rec.name}: ${message(error)}`))
    }
  }

  /** What Delete says first: what isn't landed (read now if it's awake), and the threads working or waiting there. */
  async function work(id: string): Promise<Before> {
    const rec = must(id)
    let failed: string | undefined
    if (rec.phase === 'ready' && stateOf(id) === 'connected' && rec.boxId && rec.project) {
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

  /** Give a kept machine GitHub access to a repository besides its own, a project's, or take it back: what's there says nothing of it, this does. */
  async function githubOn(id: string, project: string, repository: string, on: boolean) {
    const rec = must(id)
    if (rec.phase !== 'ready' || (on && entryOf(rec)?.thread)) throw new RpcError('not_ready', `${nameOf(rec)} isn’t a machine you keep`)
    if (on && !await deps.project(project)) throw new RpcError('not_found', `No project ${project}`)
    await change(id, (r) => { r.github = [...(r.github ?? []).filter((g) => g.project !== project || g.repository !== repository), ...(on ? [{ project, repository }] : [])] })
    if (!on) await letGo(id)
    tellGitHub()
  }

  /** What's switched on, and whether a machine has it: for the user to give a kept one more. */
  async function githubAccess(id: string): Promise<GitHubAccessRow[]> {
    const rec = must(id)
    const own = await deps.github.ownOf(await askingOf(rec))
    return Promise.all(deps.github.grants().map(async ({ id: project, repository }) => ({
      project, repository, name: (await deps.project(project))?.name ?? project,
      own: own?.id === project && own.repository?.toLowerCase() === repository.toLowerCase(),
      on: Boolean(rec.github?.some((g) => g.project === project && g.repository === repository)),
    })))
  }

  /** A template deleted by the user: its snapshot, which is this extension's. */
  async function forgetTemplate(snapshot: string) {
    const template = kept.templates.find((x) => x.snapshot === snapshot)
    if (!template) throw new RpcError('not_found', 'No such template')
    await (await providerOf(template.provider)).snapshotRemove(snapshot)
    kept.templates = kept.templates.filter((x) => x.snapshot !== snapshot)
    await save()
  }

  return {
    start, tick, create, retry, remove, rerunSetup, rebuild, applyIdle, work, overview, forgetTemplate,
    prepare, discard, lastEnvironment: (provider: string) => kept.environments?.[provider], knows: (start: string) => Boolean(find(idOf(start))), owner, removeLeft, models, update,
    tellGitHub, githubOn, githubAccess,
    sleep: (id: string) => sleepNow(id, 'user'),
    kept: () => kept,
    started: () => started,
    idle: async (id: string) => { await (locks.get(id) ?? Promise.resolve()) },
    holding: (id: string) => holding(must(id)),
  }
}

export type Engine = ReturnType<typeof createEngine>
