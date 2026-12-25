// A stand-in for Cubicle's HTTP API on localhost, after its OpenAPI document (cubicle.sh/docs/openapi.json): Boxes
// (labels, idempotent creates, start, pause, delete, the idle timer), commands (waited or streamed, cancelled, ended
// by a pause), snapshots (the disk only) and environments, with its error shapes. A Box is a folder here, its home:
// commands run for real in it, with as little as Cubicle gives (HOME, USER, LANG, a plain PATH, the environment's
// variables: no login session, no XDG_RUNTIME_DIR), unless a test says what a script does instead (`scripts`, by its
// name: what installs packages with sudo never runs here). Every request is kept (`seen`), its Authorization header
// too, so a test can say where the key went and where it didn't.
//
// Not flattering: a Box takes a while to start (`createMs`, answering 202 past `waitMs`), may end `failed`; a
// snapshot is pending a while, and the Box is `409 box_busy` meanwhile; a reused Idempotency-Key with another body is
// `409 idempotency_conflict`; `fault()` makes the next call to a route fail as Cubicle can (`503 capacity`).
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { boxScriptsRun, STAND_INS } from './fake-runners.ts'

export type Seen = { method: string; path: string; auth?: string; key?: string; body?: any }
type State = 'creating' | 'starting' | 'running' | 'pausing' | 'paused' | 'deleting' | 'failed'
export type FakeBox = {
  id: string; name: string; size: string; state: State; labels: Record<string, string>; environment: string | null
  pauseOnIdleSeconds: number | null; expiresAt: string | null; sourceSnapshotId: string | null; home: string; createdAt: string
  failure?: string | null
  /** Paused, its memory isn't kept (its disk was put back from a snapshot). */
  forgot?: boolean
}
type FakeCommand = {
  id: string; box: string; argv: string[]; state: 'pending' | 'running' | 'complete' | 'timeout' | 'cancelled' | 'failed'
  exitCode: number | null; failure: string | null; out: Buffer[]; listeners: Set<() => void>; child?: ChildProcess; stop?: AbortController; createdAt: string
}
type FakeSnapshot = { id: string; name: string; state: 'pending' | 'complete' | 'failed'; size: string; box: string; dir: string; createdAt: string; failure: string | null }

/** What a script does here instead of running: given the Box, its args and a writer for its output; its exit code. */
export type Script = (box: FakeBox, args: string[], say: (text: string) => void, context: ScriptContext) => number | Promise<number>
/** What a script is run with: the command's environment, as Cubicle gives it, and its end (paused, cancelled, at its limit). */
export type ScriptContext = { env: Record<string, string>; signal: AbortSignal }

export type FakeOptions = {
  key: string
  environments?: Record<string, Record<string, string>>
  /** Variables not marked secret, by name: their values come with the list, as Cubicle's do. */
  plainVariables?: string[]
  /** How long after a pause Cubicle says when it will delete the Box (some seconds): null until then. */
  expiryMs?: number
  /** Saved snapshots allowed (Cubicle's pay-as-you-go: 3). */
  maxSnapshots?: number | null
  sizes?: string[]
  scripts?: Record<string, Script>
  /** Every command's variables besides the environment's. */
  env?: Record<string, string>
  /** How long a new Box takes to run, and a snapshot to complete (ms). */
  createMs?: number
  snapshotMs?: number
  /** How long a complete snapshot is still being stored: until then its Box can't be deleted (ms; Cubicle: some minutes). */
  uploadMs?: number
  /** How long a `wait: true` request waits before answering 202 (Cubicle: 60 s). */
  waitMs?: number
  /**
   * The runners as portable stand-ins (fake-runners.ts) rather than the Box's own scripts, which need Debian's tools:
   * where those can't run (a Mac), unless said. Then the Box's PATH hides setsid and timeout too, so a real script
   * that would need them fails here as it would there.
   */
  standIns?: boolean
}

export type Route = 'create' | 'start' | 'pause' | 'delete' | 'snapshot' | 'command'
export type Fault = { route: Route; status: number; code: string; reason?: string; message?: string }

/** The gateway's key, as /v1/me says it. */
export const HOST_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeCubicleGatewayKeyForTests0000000000000'

let n = 0
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
const now = () => new Date().toISOString()
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/

const read = (request: IncomingMessage) => new Promise<Buffer>((resolve) => {
  const chunks: Buffer[] = []
  request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
  request.on('end', () => resolve(Buffer.concat(chunks)))
})

/** A stub of Superego's command for a Box here: `threads --json` answers what the test wrote to ~/threads.json. */
const SUPEREGO_STUB = `#!/usr/bin/env bash
if [[ $1 == threads ]]; then
  if [[ $* == *--snoozed* ]]; then echo '[]'; else cat "$HOME/threads.json" 2> /dev/null || echo '[]'; fi
  exit 0
fi
[[ $1 == --help ]] && { echo 'superego ask-home <question>'; exit 0; }
echo "superego stub: $*" >> "$HOME/superego.calls"
`

export async function fakeCubicle(options: FakeOptions) {
  // Its real path (a Mac's temporary folder is under a link): the path git and pwd say is the one Boxes are known by.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fake-cubicle-')))
  const standIns = options.standIns ?? !boxScriptsRun
  const hidden = join(root, '.hidden')
  if (standIns) {
    await mkdir(hidden, { recursive: true })
    for (const tool of ['setsid', 'timeout']) await writeFile(join(hidden, tool), `#!/bin/sh\necho "${tool}: not here" >&2\nexit 127\n`, { mode: 0o755 })
  }
  const seen: Seen[] = []
  const boxes = new Map<string, FakeBox>()
  const commands = new Map<string, FakeCommand>()
  const snapshots = new Map<string, FakeSnapshot>()
  const keys = new Map<string, string>()
  const making = new Map<string, Promise<FakeBox>>()
  const bodies = new Map<string, string>()
  const faults: Fault[] = []
  const lost: { route: Route; afterMs: number }[] = []
  const busy = new Set<string>()
  /** Boxes with a snapshot still being stored. */
  const uploading = new Map<string, string>()
  let failNextCreate: string | undefined
  const createMs = options.createMs ?? 0
  const snapshotMs = options.snapshotMs ?? 0
  const waitMs = options.waitMs ?? 60_000
  /** A route's next fault, if a test queued one. */
  const faultFor = (route: Route) => {
    const i = faults.findIndex((f) => f.route === route)
    return i < 0 ? undefined : faults.splice(i, 1)[0]
  }
  /** Whether this call to `route` is to lose its answer, if a test asked for that. */
  const losing = (route: Route) => {
    const i = lost.findIndex((l) => l.route === route)
    return i < 0 ? undefined : lost.splice(i, 1)[0]
  }
  /** The same key with another body: Cubicle's 409. */
  const conflicting = (kind: string, idem: string | undefined, body: unknown) => {
    if (!idem) return false
    const was = bodies.get(`${kind}:${idem}`)
    const now = JSON.stringify(body ?? {})
    if (was === undefined) { bodies.set(`${kind}:${idem}`, now); return false }
    return was !== now
  }
  /** Until `done` holds or `waitMs` passes: whether it settled. */
  const settle = async (done: () => boolean) => {
    const until = Date.now() + waitMs
    while (!done() && Date.now() < until) await new Promise((r) => setTimeout(r, 5))
    return done()
  }
  const environments = options.environments ?? {}
  const scripts: Record<string, Script> = { ...(standIns ? STAND_INS : {}), ...options.scripts }
  const envOf = (box: FakeBox, env: Record<string, string>) => ({
    HOME: box.home, USER: 'cubicle', LANG: 'C.UTF-8', PATH: `${standIns ? `${hidden}:` : ''}/usr/local/bin:/usr/bin:/bin`,
    ...options.env, ...environments[box.environment ?? ''], ...env,
  })
  /** Held before a command of that script runs (a test's way to stop the world mid-step). */
  const gates = new Map<string, Promise<void>>()
  const sizes = options.sizes ?? ['small', 'default']
  /** `down`: nothing answers. `refuseReplay`: a create asked for again under its key is refused so. */
  const state: { down: boolean; /** An account whose paused Boxes are kept for good. */ noExpiry?: boolean; /** Which requests fail (500), by their path; or are never answered. */ broken?: (method: string, path: string) => 'fails' | 'hangs' | undefined; /** Waited for before a request is answered. */ slow?: (method: string, path: string) => Promise<void>; refuseReplay?: { status: number; code: string } } = { down: false }
  let account = 'org-1'
  let maxSnapshots = options.maxSnapshots === undefined ? 3 : options.maxSnapshots

  const fail = (res: ServerResponse, status: number, code: string, message: string, reason?: string) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { code, message, ...(reason ? { reason } : {}) } }))
  }
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  const boxJson = (b: FakeBox) => ({
    id: b.id, name: b.name, org: { id: 'org-1', name: 'acme' }, size: b.size, baseImage: 'debian-cloud', isDesktop: false,
    environment: b.environment, labels: b.labels, state: b.state, memorySaved: b.state === 'paused' && !b.forgot, failure: b.failure ?? null,
    pauseOnIdleSeconds: b.pauseOnIdleSeconds, lastActivityAt: null, pauseAt: null, expiresAt: b.expiresAt,
    createdBy: { id: 'acme/api', identity: 'acme/api' }, sourceSnapshotId: b.sourceSnapshotId, forkedFrom: null,
    ssh: { user: 'cubicle', host: 'ssh.cubicle.test', command: `ssh ${b.id}@ssh.cubicle.test`, hostname: `${b.name}.acme.cubicle.test`, hostKey: null },
    createdAt: b.createdAt,
  })
  const commandJson = (c: FakeCommand) => ({
    id: c.id, argv: c.argv, cwd: null, state: c.state, exitCode: c.exitCode, failure: c.failure, outputTruncated: false,
    createdBy: { id: 'acme/api', identity: 'acme/api' }, createdAt: c.createdAt, startedAt: c.createdAt, completedAt: null,
  })
  const snapJson = (s: FakeSnapshot) => ({
    id: s.id, name: s.name, state: s.state, failure: s.failure, memorySaved: false, box: { id: s.box, name: boxes.get(s.box)?.name ?? s.box },
    org: { id: 'org-1', name: 'acme' }, size: s.size, baseImage: 'debian-cloud', createdAt: s.createdAt, completedAt: null,
  })
  const findBox = (ref: string) => boxes.get(ref) ?? [...boxes.values()].find((b) => b.name === ref)

  const emit = (c: FakeCommand, text: string | Buffer) => {
    c.out.push(Buffer.isBuffer(text) ? text : Buffer.from(text))
    for (const l of c.listeners) l()
  }
  const finish = (c: FakeCommand, state: FakeCommand['state'], exitCode: number | null, failure: string | null = null) => {
    if (c.state !== 'running' && c.state !== 'pending') return
    c.state = state
    c.exitCode = exitCode
    c.failure = failure
    for (const l of c.listeners) l()
  }

  async function runCommand(c: FakeCommand, box: FakeBox, env: Record<string, string>, timeoutSeconds: number) {
    c.state = 'running'
    // A Python one has no name of its own there: told by its text.
    const python = c.argv[0] === 'python3' ? Object.keys(scripts).find((s) => s.endsWith('.py') && c.argv[2]?.endsWith(readFileSync(new URL(`./box/${s}`, import.meta.url), 'utf8'))) : undefined
    const name = c.argv[0] === 'bash' && c.argv[1] === '-c' ? c.argv[3] ?? '' : python ?? ''
    const gate = gates.get(name)
    if (gate) await gate
    if (c.state !== 'running') return
    const script = scripts[name]
    if (script) {
      c.stop = new AbortController()
      const timer = setTimeout(() => { c.stop?.abort(); finish(c, 'timeout', null, `timed out after ${timeoutSeconds}s`) }, timeoutSeconds * 1000)
      try {
        finish(c, 'complete', await script(box, c.argv.slice(python ? 3 : 4), (text) => emit(c, text), { env: envOf(box, env), signal: c.stop.signal }))
      } catch (error) {
        emit(c, String(error))
        finish(c, 'complete', 1)
      } finally {
        clearTimeout(timer)
      }
      return
    }
    const child = spawn(c.argv[0]!, c.argv.slice(1), {
      cwd: box.home,
      env: envOf(box, env),
      stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    })
    c.child = child
    child.stdout.on('data', (d: Buffer) => emit(c, d))
    child.stderr.on('data', (d: Buffer) => emit(c, d))
    const timer = setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL') } catch { /* gone */ } finish(c, 'timeout', null, `timed out after ${timeoutSeconds}s`) }, timeoutSeconds * 1000)
    child.on('close', (code) => { clearTimeout(timer); finish(c, 'complete', code ?? 1) })
  }

  /** A command's process (or stand-in) stopped. */
  const end = (c: FakeCommand) => {
    c.stop?.abort()
    if (c.child?.pid) { try { process.kill(-c.child.pid, 'SIGKILL') } catch { /* gone */ } }
  }

  const stopCommands = (box: string, why: string) => {
    for (const c of commands.values()) {
      if (c.box !== box || (c.state !== 'running' && c.state !== 'pending')) continue
      end(c)
      finish(c, 'failed', null, why)
    }
  }

  async function makeBox(body: any, key: string | undefined) {
    const id = uuid()
    const home = join(root, id)
    if (body.snapshotId) {
      const s = snapshots.get(body.snapshotId)!
      await cp(s.dir, home, { recursive: true })
    } else {
      await mkdir(home, { recursive: true })
    }
    await mkdir(join(home, '.local', 'bin'), { recursive: true })
    await writeFile(join(home, '.local', 'bin', 'superego'), SUPEREGO_STUB, { mode: 0o755 })
    // Who's logged in there: its console, always (as Cubicle's machines have it), and whom a test writes in ~/who.txt.
    await writeFile(join(home, '.local', 'bin', 'who'), '#!/usr/bin/env bash\necho "cubicle  tty1         2026-12-22 16:36"\ncat "$HOME/who.txt" 2> /dev/null || true\n', { mode: 0o755 })
    const box: FakeBox = {
      id, name: body.name ?? `box-${boxes.size + 1}`, size: body.size ?? (body.snapshotId ? snapshots.get(body.snapshotId)!.size : 'default'), state: 'running',
      labels: body.labels ?? {}, environment: body.environment ?? null, pauseOnIdleSeconds: body.pauseOnIdleSeconds ?? null,
      expiresAt: null, sourceSnapshotId: body.snapshotId ?? null, home, createdAt: now(),
    }
    boxes.set(id, box)
    if (key) keys.set(`box:${key}`, id)
    return box
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x')
    const bytes = await read(req)
    // A file's bytes are kept out of what was asked: they're the Box's, and said nowhere.
    const body = bytes.length && req.headers['content-type'] !== 'application/octet-stream' ? JSON.parse(bytes.toString('utf8')) : undefined
    const auth = req.headers.authorization
    const idem = req.headers['idempotency-key'] as string | undefined
    seen.push({ method: req.method ?? 'GET', path: `${url.pathname}${url.search}`, ...(auth ? { auth } : {}), ...(idem ? { key: idem } : {}), ...(body !== undefined ? { body } : {}) })
    if (state.down) return req.socket.destroy()
    await state.slow?.(req.method ?? 'GET', url.pathname)
    const how = state.broken?.(req.method ?? 'GET', url.pathname)
    if (how === 'hangs') return
    if (how === 'fails') return fail(res, 500, 'internal', 'Broken here')
    if (auth !== `Bearer ${options.key}`) return fail(res, 401, 'unauthenticated', 'Missing or invalid credentials')
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    const [v1, kind, ref, sub, cmd, leaf] = parts
    if (v1 !== 'v1') return fail(res, 404, 'not_found', 'No such route')
    if (kind === 'me') return json(res, 200, { id: 'acme/api', identity: 'acme/api', sshGateway: { host: 'ssh.cubicle.test', publicKey: HOST_KEY }, orgs: [{ id: account, name: 'acme', role: 'owner', personal: false, boxCreateAllowed: true, suspended: false, plan: 'payg', quotas: { maxConcurrentBoxes: 10, maxSavedSnapshots: maxSnapshots, allowedBoxSizes: sizes } }] })
    if (kind === 'orgs' && sub === 'environments') return json(res, 200, { items: Object.entries(environments).map(([name, vars]) => ({ name, variables: Object.keys(vars).map((v) => ({ name: v, secret: !options.plainVariables?.includes(v), updatedAt: now(), ...(options.plainVariables?.includes(v) ? { value: vars[v] } : {}) })), boxCount: 0, createdAt: now() })), next: null })
    if (kind === 'snapshots') {
      if (!ref) return json(res, 200, { items: [...snapshots.values()].map(snapJson), next: null })
      const s = snapshots.get(ref)
      if (!s) return fail(res, 404, 'not_found', 'No such snapshot')
      if (req.method === 'DELETE') {
        if (s.state === 'pending') return fail(res, 409, 'conflict', 'Snapshot pending', 'snapshot_not_complete')
        snapshots.delete(ref); await rm(s.dir, { recursive: true, force: true }); res.writeHead(204); return res.end()
      }
      return json(res, 200, snapJson(s))
    }
    if (kind !== 'boxes') return fail(res, 404, 'not_found', 'No such route')
    if (!ref) {
      if (req.method === 'GET') {
        const labels = url.searchParams.getAll('label').map((l) => l.split(':') as [string, string])
        const items = [...boxes.values()].filter((b) => labels.every(([k, v]) => b.labels[k] === v))
        return json(res, 200, { items: items.map(boxJson), next: null })
      }
      const allowed = ['org', 'name', 'labels', 'size', 'baseImage', 'environment', 'pauseOnIdleSeconds', 'snapshotId', 'includeMemory', 'wait']
      const extra = Object.keys(body ?? {}).find((k) => !allowed.includes(k))
      if (extra) return fail(res, 400, 'invalid_request', `Unknown field ${extra}`)
      if (conflicting('box', idem, body)) return fail(res, 409, 'conflict', 'Idempotency-Key reused with other parameters', 'idempotency_conflict')
      if (idem && making.has(idem) && state.refuseReplay) return fail(res, state.refuseReplay.status, state.refuseReplay.code, state.refuseReplay.code)
      if (idem && making.has(idem)) return json(res, 200, boxJson(await making.get(idem)!))
      const fault = faultFor('create')
      if (fault) return fail(res, fault.status, fault.code, fault.message ?? fault.code, fault.reason)
      if (body?.name && !NAME.test(body.name)) return fail(res, 400, 'invalid_request', 'Bad name')
      if (body?.name && [...boxes.values()].some((b) => b.name === body.name)) return fail(res, 409, 'conflict', 'Name taken', 'name_taken')
      if (body?.snapshotId && body.baseImage) return fail(res, 400, 'invalid_request', 'baseImage and snapshotId')
      if (body?.snapshotId) {
        const s = snapshots.get(body.snapshotId)
        if (!s) return fail(res, 404, 'not_found', 'No such snapshot')
        if (s.state !== 'complete') return fail(res, 409, 'conflict', 'Snapshot not complete', 'snapshot_not_complete')
        const order = ['small', 'default', 'large', 'xlarge']
        if (body.size && order.indexOf(body.size) < order.indexOf(s.size)) return fail(res, 400, 'invalid_request', 'Smaller than the snapshot')
      }
      if (body?.size && !sizes.includes(body.size)) return fail(res, 403, 'plan_required', 'Size not on this plan')
      if (body?.environment && !environments[body.environment]) return fail(res, 404, 'not_found', 'No such environment')
      // Its answer lost: made all the same, now or a while after.
      const gone = losing('create')
      const made = (async () => {
        if (gone?.afterMs) await new Promise((r) => setTimeout(r, gone.afterMs))
        return makeBox(body ?? {}, idem)
      })()
      if (idem) making.set(idem, made)
      if (gone) req.socket.destroy()
      const box = await made
      // Starting takes a while, and may end `failed`.
      const failing = failNextCreate
      failNextCreate = undefined
      if (createMs || failing) {
        box.state = 'creating'
        setTimeout(() => { if (box.state === 'creating') { box.state = failing ? 'failed' : 'running'; box.failure = failing ?? null } }, createMs)
      }
      const settled = body?.wait ? await settle(() => box.state !== 'creating') : box.state !== 'creating'
      return json(res, settled ? 200 : 202, boxJson(box))
    }
    const box = findBox(ref)
    if (!box || account !== 'org-1') return fail(res, 404, 'not_found', 'No such Box')
    if (!sub && req.method === 'GET') return json(res, 200, boxJson(box))
    if (!sub && req.method === 'DELETE' && busy.has(box.id)) return fail(res, 409, 'conflict', 'A snapshot is in progress', 'box_busy')
    if (!sub) {
      if (req.method === 'PATCH') {
        if (body.labels) for (const [k, v] of Object.entries(body.labels)) { if (v === null) delete box.labels[k]; else box.labels[k] = v as string }
        if ('pauseOnIdleSeconds' in body) box.pauseOnIdleSeconds = body.pauseOnIdleSeconds
        if ('environment' in body) box.environment = body.environment
        return json(res, 200, boxJson(box))
      }
      if (req.method === 'DELETE') {
        const storing = uploading.get(box.id)
        if (storing) return fail(res, 409, 'conflict', `snapshot ${storing} is still uploading to durable storage; try again shortly`)
        const gone = losing('delete')
        if (gone) req.socket.destroy()
        stopCommands(box.id, 'Box deleted')
        // What the key that made it answers from now on: this Box, going, never another.
        box.state = 'deleting'
        boxes.delete(box.id)
        await rm(box.home, { recursive: true, force: true })
        res.writeHead(204)
        return res.end()
      }
    }
    if (sub === 'files' && req.method === 'PUT') {
      if (box.state !== 'running') return fail(res, 409, 'conflict', 'Box is not running', 'box_not_running')
      const path = join(box.home, url.searchParams.get('path')!)
      await mkdir(dirname(path), { recursive: true })
      await rm(path, { force: true })
      await writeFile(path, bytes, { mode: 0o600 })
      return json(res, 200, { path })
    }
    const route = sub === 'start' ? 'start' : sub === 'pause' ? 'pause' : !sub && req.method === 'DELETE' ? 'delete' : sub === 'snapshots' ? 'snapshot' : sub === 'commands' && !cmd && req.method === 'POST' ? 'command' : undefined
    if (route) {
      const fault = faultFor(route)
      if (fault) return fail(res, fault.status, fault.code, fault.message ?? fault.code, fault.reason)
      if (busy.has(box.id) && route !== 'command') return fail(res, 409, 'conflict', 'A snapshot is in progress', 'box_busy')
    }
    if ((route === 'start' || route === 'pause') && losing(route)) req.socket.destroy()
    if (sub === 'start') { box.state = 'running'; box.failure = null; box.expiresAt = null; return json(res, 200, boxJson(box)) }
    if (sub === 'pause') {
      // Paused already, it's left as it was, the day it's deleted too.
      if (box.state === 'paused') return json(res, 200, boxJson(box))
      stopCommands(box.id, 'Box paused')
      box.state = 'paused'
      const expiresAt = new Date(Date.now() + 14 * 24 * 3600_000).toISOString()
      if (state.noExpiry) box.expiresAt = null
      else if (options.expiryMs) setTimeout(() => { if (box.state === 'paused') box.expiresAt = expiresAt }, options.expiryMs)
      else box.expiresAt = expiresAt
      return json(res, 200, boxJson(box))
    }
    if (sub === 'snapshots' && req.method === 'POST') {
      if (conflicting('snap', idem, { box: box.id, body })) return fail(res, 409, 'conflict', 'Idempotency-Key reused with other parameters', 'idempotency_conflict')
      if (idem && keys.has(`snap:${idem}`)) return json(res, 200, snapJson(snapshots.get(keys.get(`snap:${idem}`)!)!))
      if (maxSnapshots !== null && snapshots.size >= maxSnapshots) return fail(res, 403, 'quota_exceeded', 'Saved snapshot limit reached')
      const id = uuid()
      const dir = join(root, `snap-${id}`)
      await cp(box.home, dir, { recursive: true })
      const s: FakeSnapshot = { id, name: body?.name ?? 'snapshot', state: snapshotMs ? 'pending' : 'complete', size: box.size, box: box.id, dir, createdAt: now(), failure: null }
      snapshots.set(id, s)
      if (idem) keys.set(`snap:${idem}`, id)
      if (options.uploadMs) {
        uploading.set(box.id, s.name)
        setTimeout(() => uploading.delete(box.id), snapshotMs + options.uploadMs).unref()
      }
      if (snapshotMs) {
        busy.add(box.id)
        setTimeout(() => { s.state = 'complete'; busy.delete(box.id) }, snapshotMs)
      }
      // A pending one answers 202 with `wait` once its wait is over: here, at once.
      return json(res, s.state === 'complete' ? 200 : 202, snapJson(s))
    }
    if (sub === 'commands') {
      if (!cmd && req.method === 'POST') {
        if (box.state !== 'running') return fail(res, 409, 'conflict', 'Box is not running', 'box_not_running')
        if (conflicting('cmd', idem, { box: box.id, body })) return fail(res, 409, 'conflict', 'Idempotency-Key reused with other parameters', 'idempotency_conflict')
        if (idem && keys.has(`cmd:${idem}`)) {
          const c = commands.get(keys.get(`cmd:${idem}`)!)!
          return json(res, 202, commandJson(c))
        }
        const timeout = body.timeoutSeconds ?? 60
        if (body.wait && timeout > 60) return fail(res, 400, 'invalid_request', 'wait needs timeoutSeconds ≤ 60')
        const c: FakeCommand = { id: uuid(), box: box.id, argv: body.argv, state: 'pending', exitCode: null, failure: null, out: [], listeners: new Set(), createdAt: now() }
        commands.set(c.id, c)
        if (idem) keys.set(`cmd:${idem}`, c.id)
        void runCommand(c, box, body.env ?? {}, timeout)
        if (!body.wait) return json(res, 202, commandJson(c))
        await new Promise<void>((resolve) => {
          const check = () => { if (c.state !== 'running' && c.state !== 'pending') { c.listeners.delete(check); resolve() } }
          c.listeners.add(check)
          check()
        })
        const out = Buffer.concat(c.out).toString('utf8')
        return json(res, 200, { ...commandJson(c), stdout: out, stderr: '' })
      }
      const c = commands.get(cmd ?? '')
      if (!c || c.box !== box.id) return fail(res, 404, 'not_found', 'No such command')
      if (leaf === 'cancel') {
        end(c)
        finish(c, 'cancelled', null, 'cancelled')
        return json(res, 202, commandJson(c))
      }
      if (leaf === 'stdout' || leaf === 'stderr') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        if (leaf === 'stderr') return res.end()
        let offset = Number(url.searchParams.get('offset') ?? 0)
        const follow = url.searchParams.get('follow') !== 'false'
        const pump = () => {
          const all = Buffer.concat(c.out)
          if (all.length > offset) { res.write(all.subarray(offset)); offset = all.length }
          if (!follow || (c.state !== 'running' && c.state !== 'pending')) { c.listeners.delete(pump); res.end() }
        }
        c.listeners.add(pump)
        req.on('close', () => c.listeners.delete(pump))
        return pump()
      }
      return json(res, 200, commandJson(c))
    }
    return fail(res, 404, 'not_found', 'No such route')
  }

  const server = createServer((req, res) => { handle(req, res).catch((error) => fail(res, 500, 'internal', String(error))) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    state,
    base, root, seen, boxes, commands, snapshots, scripts,
    /** A Box made outside this extension (the user's own), to show it's never touched. */
    async addBox(body: { name: string; labels?: Record<string, string>; size?: string }) { return makeBox(body, undefined) },
    async addSnapshot(name: string, size = 'small') {
      const id = uuid()
      const dir = join(root, `snap-${id}`)
      await mkdir(dir, { recursive: true })
      snapshots.set(id, { id, name, state: 'complete', size, box: 'elsewhere', dir, createdAt: now(), failure: null })
      return id
    },
    /** Hold commands of `script` until the function returned is called. */
    hold(script: string) {
      let release!: () => void
      gates.set(script, new Promise<void>((resolve) => { release = resolve }))
      return () => { gates.delete(script); release() }
    },
    /** Every snapshot is stored by now. */
    uploaded() { uploading.clear() },
    /** The key is another account's from now: none of these Boxes is seen by it. */
    setAccount(id: string) { account = id },
    setMaxSnapshots(max: number | null) { maxSnapshots = max },
    /** The next call to `route` fails so. */
    fault(f: Fault) { faults.push(f) },
    /** The next call to `route` is done (a create: `afterMs` later), and its connection dropped before any answer. */
    lose(route: Route, afterMs = 0) { lost.push({ route, afterMs }) },
    /** The next Box made ends `failed`, saying this. */
    failNextCreate(why: string) { failNextCreate = why },
    homeOf: (id: string) => join(root, id),
    /** Whether the runners are stand-ins here. */
    standIns,
    /** A command ended at its time limit, as Cubicle ends one. */
    limit(id: string) { const c = commands.get(id); if (c) { end(c); finish(c, 'timeout', null, 'timed out') } },
    commandsOf: (box: string) => [...commands.values()].filter((c) => c.box === box),
    async close() {
      for (const c of commands.values()) end(c)
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    },
  }
}

export type FakeCubicle = Awaited<ReturnType<typeof fakeCubicle>>
