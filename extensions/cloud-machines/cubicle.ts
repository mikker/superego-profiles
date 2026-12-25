// Cubicle (cubicle.sh) behind the provider seam: its HTTP API (/v1) with plain fetch and an org API key as a bearer
// token, never said back (errors name the call and Cubicle's code, not the request). Lifecycle calls wait inline and
// then poll the Box until it settles; creates, commands and snapshots carry an Idempotency-Key, so a retry after a
// dropped connection (or a daemon restart) resumes the same one rather than making another.
import { setTimeout as sleep } from 'node:timers/promises'
import { ProviderError, type Box, type BoxState, type Command, type NewBox, type Provider, type Ran, type RunOptions, type Size, type Snapshot } from './provider.ts'

export const API = 'https://api.cubicle.sh'

/** Active rates from cubicle.sh/pricing (per second, nothing while paused). */
export const SIZES: Size[] = [
  { id: 'small', label: 'Small · 2 vCPU, 4 GB', dollarsPerHour: 0.012 },
  { id: 'default', label: 'Default · 4 vCPU, 8 GB', dollarsPerHour: 0.024 },
  { id: 'large', label: 'Large · 8 vCPU, 16 GB', dollarsPerHour: 0.048 },
  { id: 'xlarge', label: 'XLarge · 16 vCPU, 32 GB', dollarsPerHour: 0.096 },
]

const IMAGE = 'debian-cloud'
const HOME = '/home/cubicle'
/** No answer in this long, none is waited for: past the minute (and a half, for a command) Cubicle itself waits. */
const ANSWER_MS = 120_000

type CubicleBox = {
  id: string; name: string; size: string; state: string; labels: Record<string, string>; environment: string | null
  expiresAt: string | null; memorySaved: boolean; failure: string | null; ssh?: { user: string; host: string | null } | null
}
type CubicleSnapshot = { id: string; name: string; state: Snapshot['state']; size: string; failure: string | null; createdAt: string }
type Page<T> = { items: T[]; next: string | null }

const STATES: Record<string, BoxState> = {
  creating: 'starting', starting: 'starting', restoring: 'starting', running: 'running', pausing: 'pausing',
  paused: 'asleep', deleting: 'deleting', failed: 'failed', unknown: 'unknown',
}

const toBox = (b: CubicleBox, homeOf?: (id: string) => string): Box => ({
  id: b.id, name: b.name, size: b.size, state: STATES[b.state] ?? 'unknown', labels: b.labels ?? {}, environment: b.environment,
  expiresAt: b.expiresAt ? Date.parse(b.expiresAt) : null, memorySaved: b.memorySaved === true, failure: b.failure,
  // The SSH Gateway takes the Box's id as the user and starts a paused one (the trial's finding).
  sshTarget: b.ssh?.host ? `${b.id}@${b.ssh.host}` : null,
  home: homeOf?.(b.id) ?? HOME,
})
const snapshotOf = (s: CubicleSnapshot): Snapshot => ({ id: s.id, name: s.name, state: s.state, size: s.size, failure: s.failure, createdAt: Date.parse(s.createdAt) })

/** `homeOf`: where a Box's home is, for a stand-in whose Boxes are folders here. */
/** `busyMs`: how long a Box busy snapshotting is waited out before asking again (3 s). */
export type CubicleOptions = { base?: string; answerMs?: number; pollMs?: number; settleMs?: number; busyMs?: number; homeOf?: (id: string) => string }

export function cubicle(key: string, options: CubicleOptions = {}): Provider {
  const base = options.base ?? API
  const pollMs = options.pollMs ?? 2_000
  const settleMs = options.settleMs ?? 10 * 60_000
  const origin = new URL(base).origin
  const boxOf = (b: CubicleBox) => toBox(b, options.homeOf)

  async function request<T>(what: string, method: string, path: string, body?: object, headers: Record<string, string> = {}): Promise<T> {
    const url = new URL(path, base)
    if (url.origin !== origin) throw new Error(`${what}: refused to follow ${url.origin}`)
    for (let tries = 0; ; tries++) {
      let response: Response
      let text: string
      try {
        const raw = body instanceof Uint8Array
        response = await fetch(url, {
          method, redirect: 'manual', signal: AbortSignal.timeout(options.answerMs ?? ANSWER_MS),
          headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'content-type': raw ? 'application/octet-stream' : 'application/json' }), ...headers },
          ...(body === undefined ? {} : { body: raw ? body as BodyInit : JSON.stringify(body) }),
        })
        text = await response.text()
      } catch (error) {
        const { message, cause } = error as Error & { cause?: { code?: string } }
        throw new ProviderError(`Cubicle ${what}: no answer (${cause?.code ?? message})`, 0, 'no_answer')
      }
      // Never followed: the key goes to Cubicle's own address and nowhere else.
      if (response.status >= 300 && response.status < 400) throw new ProviderError(`Cubicle ${what}: refused a redirect to ${response.headers.get('location') ?? 'elsewhere'}`, response.status, 'redirect')
      if (response.status === 204) return undefined as T
      let json: any
      try { json = text ? JSON.parse(text) : undefined } catch { json = undefined }
      if (response.ok) return json as T
      const error = json?.error as { code?: string; message?: string; reason?: string; retryAfterSeconds?: number } | undefined
      // Rate limits: always waited out (repeated 429s block the address for an hour); a Box busy snapshotting, later.
      if (response.status === 429 && tries < 5) { await sleep((error?.retryAfterSeconds ?? 5) * 1000); continue }
      if (response.status === 409 && (error?.reason === 'retry' || error?.reason === 'box_busy') && tries < 10) { await sleep(error.reason === 'retry' ? 200 : options.busyMs ?? 3_000); continue }
      throw new ProviderError(`Cubicle ${what}: ${response.status} ${error?.code ?? response.statusText}${error?.message ? `: ${error.message}` : ''}`,
        response.status, error?.code ?? String(response.status), error?.reason)
    }
  }

  const ref = (id: string) => `/v1/boxes/${encodeURIComponent(id)}`
  let org: Promise<{ id: string; name: string; snapshots: number | null; sizes: string[]; gateway: { host: string; publicKey: string } | null }> | undefined
  const me = () => org ??= request<{ orgs: { id: string; name: string; quotas?: { maxSavedSnapshots: number | null; allowedBoxSizes: string[] } }[]; sshGateway?: { host: string; publicKey: string } }>('who am I', 'GET', '/v1/me')
    .then((m) => {
      const first = m.orgs[0]
      if (!first) throw new Error('Cubicle: this API key belongs to no organization')
      return { id: first.id, name: first.name, snapshots: first.quotas?.maxSavedSnapshots ?? null, sizes: first.quotas?.allowedBoxSizes ?? SIZES.map((s) => s.id), gateway: m.sshGateway ?? null }
    })
    .catch((error) => { org = undefined; throw error })

  async function get(id: string) {
    try {
      return boxOf(await request<CubicleBox>('get Box', 'GET', ref(id)))
    } catch (error) {
      if (error instanceof ProviderError && error.status === 404) return null
      throw error
    }
  }
  /** The Box once `done` says it settled, polled; `failed` throws with Cubicle's reason. */
  async function until(id: string, what: string, done: (box: Box) => boolean) {
    const deadline = Date.now() + settleMs
    for (;;) {
      const box = await get(id)
      if (!box) throw new ProviderError(`Cubicle ${what}: the Box is gone`, 404, 'not_found')
      if (done(box)) return box
      if (box.state === 'failed') throw new ProviderError(`Cubicle ${what}: the Box failed${box.failure ? `: ${box.failure}` : ''}`, 500, 'box_failed')
      if (Date.now() > deadline) throw new ProviderError(`Cubicle ${what}: still ${box.state} after ${Math.round(settleMs / 60_000)} minutes`, 504, 'timeout')
      await sleep(pollMs)
    }
  }

  async function all<T>(what: string, path: string, query: URLSearchParams, limit = true): Promise<T[]> {
    const items: T[] = []
    for (let cursor: string | null = null; ;) {
      const q = new URLSearchParams(query)
      if (limit) q.set('limit', '200')
      if (cursor) q.set('cursor', cursor)
      const page: Page<T> = await request<Page<T>>(what, 'GET', `${path}?${q}`)
      items.push(...page.items)
      if (!page.next) return items
      cursor = page.next
    }
  }

  return {
    id: 'cubicle',
    name: 'Cubicle',
    async account() { return (await me()).id },
    sizes: () => SIZES,
    async limits() { const m = await me(); return { snapshots: m.snapshots, sizes: m.sizes } },
    async hostKey() { return (await me()).gateway },
    async environments() {
      const { name } = await me()
      const items = await all<{ name: string; variables: { name: string }[] }>('list environments', `/v1/orgs/${encodeURIComponent(name)}/environments`, new URLSearchParams(), false)
      // Cubicle gives the value of a variable that isn't marked secret with its name: it goes no further than this.
      return items.map((e) => ({ name: e.name, variables: e.variables.map((v) => v.name) }))
    },
    async create(box: NewBox) {
      const made = await request<CubicleBox>('create Box', 'POST', '/v1/boxes', {
        name: box.name, size: box.size, labels: box.labels, pauseOnIdleSeconds: box.idleSeconds, wait: true,
        ...(box.environment ? { environment: box.environment } : {}),
        ...(box.template ? { snapshotId: box.template, includeMemory: false } : { baseImage: IMAGE }),
      }, { 'idempotency-key': box.key })
      // As it is now (perhaps still starting): its id is the caller's to keep before waiting on it (`running`).
      return boxOf(made)
    },
    running: (id) => until(id, 'start Box', (b) => b.state === 'running'),
    get,
    async list(labels) {
      const q = new URLSearchParams()
      for (const [k, v] of Object.entries(labels)) q.append('label', `${k}:${v}`)
      return (await all<CubicleBox>('list Boxes', '/v1/boxes', q)).map(boxOf)
        // Cubicle filters by label; checked again here, so nothing unlabelled is ever taken for ours.
        .filter((b) => Object.entries(labels).every(([k, v]) => b.labels[k] === v))
    },
    async start(id) {
      await request('start Box', 'POST', `${ref(id)}/start`, { wait: true })
      return until(id, 'start Box', (b) => b.state === 'running')
    },
    async pause(id) {
      await request('pause Box', 'POST', `${ref(id)}/pause`, { wait: true })
      return until(id, 'pause Box', (b) => {
        // Its memory couldn't be saved: it runs on, and costs, while Cubicle tries again by itself.
        if (b.state === 'running' && b.failure) throw new ProviderError(`Cubicle pause Box: it still runs: ${b.failure}`, 409, 'pause_failed')
        return b.state === 'asleep'
      })
    },
    async remove(id) {
      try {
        await request('delete Box', 'DELETE', `${ref(id)}?wait=true`)
      } catch (error) {
        if (error instanceof ProviderError && error.status === 404) return
        throw error
      }
      const deadline = Date.now() + settleMs
      while (await get(id)) {
        if (Date.now() > deadline) throw new ProviderError('Cubicle delete Box: still there', 504, 'timeout')
        await sleep(pollMs)
      }
    },
    async setIdle(id, seconds) { await request('update Box', 'PATCH', ref(id), { pauseOnIdleSeconds: seconds }) },
    async write(id, path, bytes) { await request('write file', 'PUT', `${ref(id)}/files?path=${encodeURIComponent(path)}`, bytes) },
    async exec(id, argv, options: RunOptions = {}): Promise<Ran> {
      const ran = await request<{ stdout: string | null; stderr: string | null; state: Ran['state']; exitCode: number | null; failure: string | null }>(
        'run command', 'POST', `${ref(id)}/commands`,
        { argv, wait: true, timeoutSeconds: Math.min(options.timeoutSeconds ?? 60, 60), ...(options.env ? { env: options.env } : {}) },
        options.key ? { 'idempotency-key': options.key } : {})
      return { exitCode: ran.exitCode, stdout: `${ran.stdout ?? ''}${ran.stderr ?? ''}`, state: ran.state, failure: ran.failure }
    },
    async run(id, argv, options: RunOptions = {}): Promise<Command> {
      const c = await request<Command>('start command', 'POST', `${ref(id)}/commands`,
        { argv, timeoutSeconds: options.timeoutSeconds ?? 3600, ...(options.env ? { env: options.env } : {}) },
        options.key ? { 'idempotency-key': options.key } : {})
      return { id: c.id, state: c.state, exitCode: c.exitCode, failure: c.failure }
    },
    async command(id, command) {
      const c = await request<Command>('get command', 'GET', `${ref(id)}/commands/${encodeURIComponent(command)}`)
      return { id: c.id, state: c.state, exitCode: c.exitCode, failure: c.failure }
    },
    async *output(id, command, offset, signal) {
      const url = new URL(`${ref(id)}/commands/${encodeURIComponent(command)}/stdout?offset=${offset}&follow=true`, base)
      const response = await fetch(url, { redirect: 'manual', headers: { authorization: `Bearer ${key}` }, ...(signal ? { signal } : {}) })
      if (!response.ok || !response.body) throw new ProviderError(`Cubicle read output: ${response.status}`, response.status, String(response.status))
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) yield chunk
    },
    async cancel(id, command) { await request('cancel command', 'POST', `${ref(id)}/commands/${encodeURIComponent(command)}/cancel`) },
    async snapshot(id, name, key) {
      return snapshotOf(await request<CubicleSnapshot>('take snapshot', 'POST', `${ref(id)}/snapshots`, { name, includeMemory: false, wait: true }, { 'idempotency-key': key }))
    },
    async snapshotGet(id) {
      try {
        return snapshotOf(await request<CubicleSnapshot>('get snapshot', 'GET', `/v1/snapshots/${encodeURIComponent(id)}`))
      } catch (error) {
        if (error instanceof ProviderError && error.status === 404) return null
        throw error
      }
    },
    async snapshotRemove(id) {
      try {
        await request('delete snapshot', 'DELETE', `/v1/snapshots/${encodeURIComponent(id)}`)
      } catch (error) {
        if (error instanceof ProviderError && error.status === 404) return
        throw error
      }
    },
    async snapshots() {
      const { name } = await me()
      return (await all<CubicleSnapshot>('list snapshots', '/v1/snapshots', new URLSearchParams({ org: name }))).map(snapshotOf)
    },
  }
}
