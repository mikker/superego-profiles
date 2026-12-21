// Daemon tests for the gunk extension, against a fake Gunk host: helpers; tools and what reaches the transcript;
// references (close, restart, reopen, mention, two servers, missing server, offline, denied, gone, forget); project pins
// and forks; watches resumed after a restart and re-read after a reconnect; bindings (review, dedupe, delivery, revoke).
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defineAction, defineDaemonExtension, obj, opt, str, unknown } from 'superego'
import { callTool, say, testDaemon, type TestDaemon, type TestDaemonOptions } from 'superego/testing'
import { actorWords, extractJsonPatch, gunkExtension, normalizeState } from './daemon.ts'
import { aliasOf, serverKeyOf } from './refs.ts'
import { submissionIdsOfOp, submissionsOf } from './bindings.ts'
import {
  KEY, parseGunkUrl, pointerMatches, REFS_VALUE,
  type CanvasSyncResult, type GunkItemMeta, type GunkOpenView, type GunkThreadState, type PinView, type ThreadFacts,
} from './shared.ts'
import type { WebSocketLike } from './watch.ts'

const daemons: TestDaemon[] = []
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(daemons.splice(0).map((d) => d.close()))
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'gunk-ext-test-'))
  dirs.push(dir)
  return dir
}

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms))

export class FakeSocket implements WebSocketLike {
  onopen: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  closed = false
  readonly url: string
  constructor(url: string) {
    this.url = url
  }
  /** Open, saying hello at `dataRev` as the server does on every connect. */
  emitOpen(dataRev?: number) {
    this.onopen?.({})
    if (dataRev !== undefined) this.emitMessage({ type: 'hello', role: 'read', dataRev, textRev: 0, data: null, text: null, peers: [] })
  }
  emitMessage(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) })
  }
  emitClose(code = 1000, reason = '') {
    this.closed = true
    this.onclose?.({ code, reason })
  }
  close(code = 1000, reason = '') {
    this.closed = true
    this.onclose?.({ code, reason })
  }
}

type Rec = { origin: string; meta: GunkItemMeta; body: string; data: Record<string, unknown>; files: Map<string, Uint8Array> }

const tokenOf = (p: string) => p.split('/').map((t) => t.replace(/~1/g, '/').replace(/~0/g, '~'))

function getAt(root: unknown, ptr: string): { found: boolean; value?: unknown } {
  if (!ptr) return { found: true, value: root }
  let cur: unknown = root
  for (const t of tokenOf(ptr.slice(1))) {
    if (!cur || typeof cur !== 'object' || !(t in (cur as Record<string, unknown>))) return { found: false }
    cur = (cur as Record<string, unknown>)[t]
  }
  return { found: true, value: cur }
}

function setAt(root: Record<string, unknown>, ptr: string, fn: (prev: unknown) => unknown | undefined) {
  const tokens = tokenOf(ptr.slice(1))
  let cur: Record<string, unknown> = root
  for (const t of tokens.slice(0, -1)) {
    if (!cur[t] || typeof cur[t] !== 'object') cur[t] = {}
    cur = cur[t] as Record<string, unknown>
  }
  const last = tokens[tokens.length - 1]!
  const next = fn(cur[last])
  if (next === undefined) delete cur[last]
  else cur[last] = next
}

/**
 * A fake Gunk host for any number of origins (each its own server, numbering its items from 1, so two servers have the
 * same item IDs). Tokens: `gk_test_token` sees everything, `gk_other` sees nothing (404, as Gunk hides what a token
 * can't open), `gk_revoked` is refused (401). `offline` makes every request fail as a network error would.
 */
function makeFakeGunk() {
  const items = new Map<string, Rec>()
  const seq = new Map<string, number>()
  const state = { offline: false }
  const keyOf = (origin: string, id: string) => `${origin} ${id}`

  function create(origin: string, body: Record<string, unknown>): Rec {
    const n = (seq.get(origin) ?? 0) + 1
    seq.set(origin, n)
    const id = `01TESTITEM00000000000000${String(n).padStart(2, '0')}AbCdEf`
    const now = '2026-01-01T00:00:00Z'
    const access = (body.linkAccess as GunkItemMeta['linkAccess'] | undefined) ?? 'none'
    const meta: GunkItemMeta = {
      id,
      slug: (body.slug as string | undefined) ?? null,
      title: String(body.title ?? 'Untitled'),
      tags: (body.tags as string[] | undefined) ?? [],
      linkAccess: access,
      viewToken: access === 'none' ? null : `${id}.viewsec`,
      editToken: access === 'write' ? `${id}.editsec` : null,
      accessVersion: 1,
      pinned: Boolean(body.pinned),
      expiresAt: null,
      textRev: 1,
      dataRev: 1,
      hasIndexHtml: false,
      fileCount: 0,
      totalBytes: 0,
      createdAt: now,
      updatedAt: now,
    }
    const rec: Rec = { origin, meta, body: String(body.body ?? ''), data: (body.data as Record<string, unknown> | undefined) ?? {}, files: new Map() }
    items.set(keyOf(origin, id), rec)
    return rec
  }

  const fetchImpl: typeof fetch = async (input, init) => {
    if (state.offline) throw new TypeError('fetch failed')
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const method = (init?.method ?? 'GET').toUpperCase()
    const auth = new Headers(init?.headers).get('authorization')
    if (new Headers(init?.headers).has('gunk-thread')) throw new Error('a thread ID was sent to Gunk')
    if (auth === 'Bearer gk_revoked') return Response.json({ error: { code: 'unauthorized', message: 'token revoked' } }, { status: 401 })
    if (auth !== 'Bearer gk_test_token' && auth !== 'Bearer gk_other') {
      return Response.json({ error: { code: 'unauthorized', message: 'bad token' } }, { status: 401 })
    }
    const sees = auth === 'Bearer gk_test_token'
    const notFound = (what = 'no such item') => Response.json({ error: { code: 'not_found', message: what } }, { status: 404 })

    if (method === 'GET' && url.pathname === '/api/items') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase()
      const rows = [...items.values()]
        .filter((r) => r.origin === url.origin && sees)
        .map((r) => r.meta)
        .filter((m) => !q || m.title.toLowerCase().includes(q) || (m.slug ?? '').toLowerCase().includes(q))
      return Response.json({ items: rows, cursor: null })
    }

    if (method === 'POST' && url.pathname === '/api/items') {
      const rec = create(url.origin, JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      return Response.json({
        item: rec.meta,
        viewUrl: rec.meta.viewToken ? `${url.origin}/s/${rec.meta.viewToken}/` : null,
        editUrl: rec.meta.editToken ? `${url.origin}/s/${rec.meta.editToken}/` : null,
      })
    }

    const m = /^\/api\/items\/([^/]+)(.*)$/.exec(url.pathname)
    if (!m) return notFound(`unhandled ${method} ${url.pathname}`)
    const itemId = decodeURIComponent(m[1]!)
    const rest = m[2] ?? ''
    const rec = items.get(keyOf(url.origin, itemId)) ?? [...items.values()].find((r) => r.origin === url.origin && r.meta.slug === itemId)
    if (!rec || !sees) return notFound()

    if (method === 'GET' && rest === '') {
      const files = [...rec.files.entries()].map(([path, bytes]) => ({
        path,
        contentType: path.endsWith('.html') ? 'text/html' : 'application/octet-stream',
        size: bytes.byteLength,
        etag: '"e1"',
        updatedAt: rec.meta.updatedAt,
      }))
      return Response.json({
        item: rec.meta,
        ...(url.searchParams.get('body') === '0' ? {} : { body: rec.body }),
        ...(url.searchParams.get('data') === '0' ? {} : { data: rec.data }),
        files,
      })
    }

    if (method === 'PATCH' && rest === '') {
      const patch = JSON.parse(String(init?.body ?? '{}')) as Partial<GunkItemMeta>
      if (patch.title) rec.meta.title = patch.title
      return Response.json({ item: rec.meta })
    }

    if (method === 'POST' && rest === '/open') {
      return Response.json({ url: `${url.origin}/c/cap_${rec.meta.id}_v${rec.meta.accessVersion}/`, expiresAt: '2026-01-01T01:00:00Z', role: 'write' })
    }

    if (method === 'GET' && rest === '/history') {
      return Response.json([{ id: 1, createdAt: '2026-01-01T00:00:00Z', textRev: 1, dataRev: 1, actor: 'owner', preview: 'Initial' }])
    }

    if (method === 'POST' && rest === '/restore') {
      rec.meta.textRev += 1
      rec.meta.dataRev += 1
      return Response.json({ textRev: rec.meta.textRev, dataRev: rec.meta.dataRev })
    }

    if (method === 'POST' && rest === '/share') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { linkAccess?: GunkItemMeta['linkAccess']; rotate?: string }
      if (body.linkAccess || body.rotate) {
        if (body.linkAccess) rec.meta.linkAccess = body.linkAccess
        rec.meta.accessVersion += 1
        rec.meta.viewToken = rec.meta.linkAccess === 'none' ? null : `${rec.meta.id}.view${rec.meta.accessVersion}`
        rec.meta.editToken = rec.meta.linkAccess === 'write' ? `${rec.meta.id}.edit${rec.meta.accessVersion}` : null
      }
      return Response.json({
        item: rec.meta,
        viewUrl: rec.meta.viewToken ? `${url.origin}/s/${rec.meta.viewToken}/` : null,
        editUrl: rec.meta.editToken ? `${url.origin}/s/${rec.meta.editToken}/` : null,
      })
    }

    if (method === 'POST' && rest === '/text/patch') {
      const { oldText, newText } = JSON.parse(String(init?.body ?? '{}')) as { oldText: string; newText: string }
      if (!rec.body.includes(oldText)) return Response.json({ error: { code: 'conflict', message: 'not found' } }, { status: 409 })
      rec.body = rec.body.replace(oldText, newText)
      rec.meta.textRev += 1
      return Response.json({ textRev: rec.meta.textRev })
    }

    if (rest.startsWith('/data')) {
      const ptr = decodeURIComponent(rest.slice('/data'.length))
      if (method === 'GET') {
        const got = getAt(rec.data, ptr)
        if (!got.found) return notFound('no value at that path')
        return new Response(JSON.stringify(got.value ?? null), { status: 200, headers: { 'Content-Type': 'application/json', ETag: `"d${rec.meta.dataRev}"` } })
      }
      const ifMatch = new Headers(init?.headers).get('if-match')
      if (ifMatch && ifMatch !== `"d${rec.meta.dataRev}"`) {
        return Response.json({ error: { code: 'conflict', message: 'stale revision' } }, { status: 409 })
      }
      const body = init?.body ? JSON.parse(String(init.body)) as unknown : undefined
      if (method === 'PATCH') {
        if (!ptr) Object.assign(rec.data, body as Record<string, unknown>)
        else setAt(rec.data, ptr, (prev) => ({ ...(prev as Record<string, unknown> | undefined), ...(body as Record<string, unknown>) }))
      } else if (method === 'PUT') {
        if (!ptr) rec.data = body as Record<string, unknown>
        else setAt(rec.data, ptr, () => body)
      } else if (method === 'POST') {
        setAt(rec.data, ptr, (prev) => [...((prev as unknown[] | undefined) ?? []), (body as { value: unknown }).value])
      } else if (method === 'DELETE') {
        setAt(rec.data, ptr, () => undefined)
      }
      rec.meta.dataRev += 1
      return Response.json({ dataRev: rec.meta.dataRev })
    }

    if (rest.startsWith('/files/')) {
      const path = rest.slice('/files/'.length).split('/').map(decodeURIComponent).join('/')
      if (method === 'PUT') {
        const bytes = init?.body instanceof Blob
          ? new Uint8Array(await init.body.arrayBuffer())
          : init?.body instanceof Uint8Array
            ? init.body
            : new TextEncoder().encode(String(init?.body ?? ''))
        rec.files.set(path, bytes)
        rec.meta.fileCount = rec.files.size
        rec.meta.hasIndexHtml = rec.files.has('index.html')
        rec.meta.totalBytes = [...rec.files.values()].reduce((n, b) => n + b.byteLength, 0)
        return Response.json({ path, contentType: 'text/html', size: bytes.byteLength, etag: '"e1"', updatedAt: rec.meta.updatedAt })
      }
      if (method === 'DELETE') {
        rec.files.delete(path)
        rec.meta.fileCount = rec.files.size
        rec.meta.hasIndexHtml = rec.files.has('index.html')
        return new Response(null, { status: 204 })
      }
    }

    return notFound(`unhandled ${method} ${url.pathname}`)
  }

  /** An item on a server, by origin and ID. */
  const get = (origin: string, id: string) => items.get(keyOf(origin, id))
  /** Delete an item (as the owner does in the dashboard). */
  const remove = (origin: string, id: string) => items.delete(keyOf(origin, id))
  return { fetchImpl, items, create, get, remove, state }
}

type Fake = ReturnType<typeof makeFakeGunk>

/** Asks the gunk mention resolver as the bundled Mentions extension does (it isn't in a test daemon). */
const mentionProbe = defineDaemonExtension({
  name: 'probe',
  setup(superego) {
    superego.method('probe.mention', async ({ thread, id }) => {
      const info = await superego.threads.get(thread)
      const resolve = superego.mentionResolver('gunk', info)
      return (await resolve?.({ ref: `@gunk:${id}`, id })) ?? null
    }, { params: obj({ thread: str(), id: str() }) })
  },
})

const A = 'https://gunk-a.example'
const B = 'https://gunk-b.example'

async function start(fake: Fake, opts: { model?: TestDaemonOptions['model']; sockets?: FakeSocket[]; url?: string; token?: string; extra?: TestDaemonOptions } = {}) {
  const daemon = await testDaemon({
    ...opts.extra,
    extensions: [
      ...(opts.extra?.extensions ?? []),
      gunkExtension({
        fetch: fake.fetchImpl,
        wsFactory: (url) => {
          const s = new FakeSocket(url)
          opts.sockets?.push(s)
          return s
        },
      }),
    ],
    ...(opts.model ? { model: opts.model } : {}),
  })
  daemons.push(daemon)
  await daemon.dispatch('settings.set', { key: KEY.url, value: opts.url ?? A })
  await daemon.setSecret(KEY.token, opts.token ?? 'gk_test_token')
  return daemon
}

const stateOf = async (daemon: TestDaemon, thread: string) => {
  const watched = await daemon.watch<GunkThreadState | null>(REFS_VALUE, { scope: thread })
  await watched.until((v) => v !== null, 'state published')
  const value = watched.value!
  await watched.stop()
  return value
}

const until = async <T>(daemon: TestDaemon, thread: string, check: (s: GunkThreadState) => T | undefined | false, what: string) => {
  const watched = await daemon.watch<GunkThreadState | null>(REFS_VALUE, { scope: thread })
  const value = await watched.until((v) => v !== null && Boolean(check(v)), what)
  await watched.stop()
  return value!
}

/** What must never reach state, transcripts or the model: URLs, share tokens, capabilities. */
const SECRETS = /https?:\/\/|\/c\/cap_|\/s\/|viewsec|editsec|\.view\d|\.edit\d|viewToken|editToken|ownerUrl/

describe('shared helpers', () => {
  it('parses dashboard and share links for the configured origin', () => {
    expect(parseGunkUrl('https://gunk.work/_/items/abc123', 'https://gunk.work')).toEqual({ item: 'abc123', kind: 'dashboard' })
    expect(parseGunkUrl('https://gunk.work/s/abc123.secret/index.html', 'https://gunk.work')).toEqual({ item: 'abc123', kind: 'share' })
    expect(parseGunkUrl('https://other.example/_/items/abc123', 'https://gunk.work')).toBeNull()
  })

  it('matches watched JSON pointers accurately', () => {
    expect(pointerMatches(null, '/anything')).toBe(true)
    expect(pointerMatches('/decisions', '/decisions')).toBe(true)
    expect(pointerMatches('/decisions', '/decisions/item1')).toBe(true)
    expect(pointerMatches('/decisions/item1', '/decisions')).toBe(true)
    expect(pointerMatches('/decisions', '')).toBe(true)
    expect(pointerMatches('/decisions', '', 'merge', { other: 1 })).toBe(false)
    expect(pointerMatches('/decisions', '', 'merge', { decisions: { a: 1 } })).toBe(true)
    expect(pointerMatches('/decisions', '/other')).toBe(false)
    expect(pointerMatches('/decisions', '/decisions2')).toBe(false)
  })

  it('extracts JSON patch objects from plain or fenced quick-model replies', () => {
    expect(extractJsonPatch('{"turn":"X","board":{"c4":"O"}}')).toEqual({ turn: 'X', board: { c4: 'O' } })
    expect(extractJsonPatch('```json\n{"ok":true}\n```')).toEqual({ ok: true })
    expect(extractJsonPatch('no json here')).toBeNull()
    expect(extractJsonPatch('[1,2,3]')).toBeNull()
  })

  it('keys servers by origin and gives one item on two servers two aliases', () => {
    expect(serverKeyOf('https://gunk.work/')).toBe(serverKeyOf('https://GUNK.work'))
    expect(serverKeyOf('https://gunk.work')).not.toBe(serverKeyOf('https://gunk.example'))
    expect(serverKeyOf('https://gunk.work')).toMatch(/^s_[a-z2-7]{10}$/)
    const id = '01TESTITEM0000000000000001AbCdEf'
    const a = aliasOf(serverKeyOf(A), id)
    expect(a).toMatch(/^g_[a-z2-7]{8}$/)
    expect(aliasOf(serverKeyOf(A), id)).toBe(a)
    expect(aliasOf(serverKeyOf(B), id)).not.toBe(a)
  })

  it('reads earlier versions’ thread state as references on the configured server', () => {
    const server = serverKeyOf(A)
    const st = normalizeState({ items: [{ id: 'X1', title: 'Old', hasIndexHtml: true }], canvasItem: 'X1' }, server)
    expect(st.refs).toEqual([{ alias: aliasOf(server, 'X1'), server, item: 'X1', title: 'Old', app: true, at: 0 }])
    expect(st.canvasItem).toBe('X1')
    expect(normalizeState([{ id: 'X2', title: 'Older' }], server).refs[0]?.item).toBe('X2')
    expect(normalizeState(undefined, server)).toEqual({ refs: [] })
  })

  it('finds submissions under a bound path, and which one an op touched', () => {
    expect(submissionsOf({ r1: { a: 1 }, r2: 'x' }).map((s) => s.id)).toEqual(['r1', 'r2'])
    expect(submissionsOf([{ id: 'a' }, { nope: 1 }, 3, { id: 'b' }]).map((s) => s.id)).toEqual(['a', 'b'])
    expect(submissionsOf(42)).toEqual([])
    expect(submissionIdsOfOp('/requests', '/requests/r1/status', 'set', 'done')).toEqual(['r1'])
    expect(submissionIdsOfOp('/requests', '/requests', 'merge', { r2: {}, r3: {} })).toEqual(['r2', 'r3'])
    expect(submissionIdsOfOp('/requests', '/notes', 'set', 1)).toEqual([])
    expect(submissionIdsOfOp('/a~1b', '/a~1b/x~1y', 'set', 1)).toEqual(['x/y'])
    expect(actorWords('guest:ab12cd34')).toContain('unverified')
  })
})

describe('tools and references', () => {
  it('pushes a folder, shares it, and keeps URLs and tokens out of the transcript and state', async () => {
    const fake = makeFakeGunk()
    const folder = await tempDir()
    await mkdir(join(folder, 'app'))
    await writeFile(join(folder, 'app', 'index.html'), '<h1>Hello</h1>')
    await writeFile(join(folder, 'app', 'app.js'), 'console.log(1)')

    const daemon = await start(fake, {
      model: [
        callTool('gunk_push', { path: 'app', title: 'Demo App', linkAccess: 'read', openPane: false }),
        callTool('gunk_share', { item: 'demo-not-a-slug-yet', linkAccess: 'write' }),
        say('Pushed!'),
      ],
    })
    const thread = await daemon.thread('Push the app', { cwd: folder })
    expect(thread.status.state).toBe('done')

    const rec = [...fake.items.values()][0]!
    expect(rec.files.has('index.html')).toBe(true)
    expect(rec.files.has('app.js')).toBe(true)

    const alias = aliasOf(serverKeyOf(A), rec.meta.id)
    const facts = (await daemon.facts(thread.id)).gunk as ThreadFacts | undefined
    expect(facts?.items[0]).toEqual({ alias, title: 'Demo App', app: true })

    const calls = await daemon.toolCalls(thread.id)
    expect(calls[0]?.result?.text).toContain(alias)
    expect(calls[1]?.result?.isError).toBe(true) // an unknown slug is gone, not a new item
    const transcript = await daemon.transcript(thread.id)
    expect(transcript).not.toMatch(SECRETS)
    expect(JSON.stringify(await stateOf(daemon, thread.id))).not.toMatch(SECRETS)

    // The pane's own call gets the capability and the share links; they stay there.
    const shared = await daemon.dispatch('gunk.share', { item: alias, linkAccess: 'write', thread: thread.id }) as { editUrl: string | null }
    expect(shared.editUrl).toContain(`/s/${rec.meta.id}.edit`)
    const opened = await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: thread.id })
    expect(opened.state === 'ok' && opened.ownerUrl).toBe(`${A}/c/cap_${rec.meta.id}_v2/`)
    expect(JSON.stringify(await stateOf(daemon, thread.id))).not.toMatch(SECRETS)

    const listed = await daemon.call('gunk.list', { q: 'demo' }) as { items: (GunkItemMeta & { ref: string })[] }
    expect(listed.items.map((i) => i.ref)).toEqual([alias])
  })

  it('reopens by reference after close and restart, resolves a mention, and changes the item through it', async () => {
    const fake = makeFakeGunk()
    const folder = await tempDir()
    await writeFile(join(folder, 'index.html'), '<h1>Board</h1>')
    const daemon = await start(fake, {
      model: [
        callTool('gunk_push', { path: 'index.html', title: 'Board' }),
        say('Opened it.'),
      ],
      extra: { extensions: [mentionProbe] },
    })
    const thread = await daemon.thread('Push the board', { cwd: folder })
    const rec = [...fake.items.values()][0]!
    const alias = aliasOf(serverKeyOf(A), rec.meta.id)

    // Pushing opened it by reference (no URL in the pane's params).
    const transcript = await daemon.transcript(thread.id)
    expect(transcript).not.toMatch(SECRETS)

    // Restart: the reference is the thread's, and opens again with a fresh capability.
    await daemon.restart({
      model: [
        callTool('gunk_data_patch', { item: alias, op: 'merge', pointer: '', value: { done: true }, ifRev: rec.meta.dataRev }),
        say('Changed.'),
      ],
    })
    const reopened = await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: thread.id, includeContent: false })
    expect(reopened.state).toBe('ok')
    expect(reopened.ref?.alias).toBe(alias)

    // Attached to a message: the agent is told what it is and which tool reads it, nothing more.
    const done = await daemon.send(thread.id, `Mark @gunk:${alias} done`)
    expect(done.status.state).toBe('done')
    const told = await daemon.transcript(thread.id)
    expect(told).toContain(`@gunk:${alias}`)
    expect(told).not.toMatch(SECRETS)
    // What the Mentions extension tells the agent with it, as the gunk resolver answers it.
    const said = await daemon.call<string | null>('probe.mention', { thread: thread.id, id: alias })
    expect(said).toContain(`reference ${alias}`)
    expect(said).toContain('gunk_get')
    expect(said).not.toMatch(SECRETS)
    expect(await daemon.call('probe.mention', { thread: thread.id, id: 'g_aaaaaaaa' })).toBeNull()
    expect(fake.get(A, rec.meta.id)!.data).toEqual({ done: true })
  })

  it('never takes one server’s reference for another’s item with the same ID, and says why each can’t open', async () => {
    const fake = makeFakeGunk()
    const onA = fake.create(A, { title: 'On A' })
    const onB = fake.create(B, { title: 'On B' })
    expect(onA.meta.id).toBe(onB.meta.id) // the collision the server key is for

    const daemon = await start(fake)
    const thread = await daemon.thread()
    const opened = await daemon.call<GunkOpenView>('gunk.open', { target: onA.meta.id, thread: thread.id })
    expect(opened.state).toBe('ok')
    const alias = opened.ref!.alias

    // The machine now points at server B: A's reference doesn't open B's item, and nothing is made in its place.
    await daemon.dispatch('settings.set', { key: KEY.url, value: B })
    const missing = await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: thread.id })
    expect(missing).toMatchObject({ state: 'missing-server', ref: { alias, title: 'On A' } })
    const onBView = await daemon.call<GunkOpenView>('gunk.open', { target: onB.meta.id, thread: thread.id })
    expect(onBView.state === 'ok' && onBView.item.title).toBe('On B')
    expect(onBView.ref?.alias).not.toBe(alias)
    expect(fake.items.size).toBe(2)

    await daemon.dispatch('settings.set', { key: KEY.url, value: A })
    fake.state.offline = true
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: thread.id })).state).toBe('offline')
    fake.state.offline = false

    await daemon.setSecret(KEY.token, 'gk_revoked')
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: thread.id })).state).toBe('denied')
    await daemon.setSecret(KEY.token, 'gk_other')
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: thread.id })).state).toBe('gone')
    await daemon.setSecret(KEY.token, null)
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: thread.id })).state).toBe('missing-server')

    await daemon.setSecret(KEY.token, 'gk_test_token')
    fake.remove(A, onA.meta.id)
    const gone = await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: thread.id })
    expect(gone).toMatchObject({ state: 'gone', ref: { alias } })
    expect((await stateOf(daemon, thread.id)).refs.map((r) => r.alias)).toContain(alias)

    // Forget drops the reference, not the item.
    fake.items.set(`${A} ${onA.meta.id}`, onA)
    expect(await daemon.dispatch('gunk.forget', { thread: thread.id, ref: alias })).toEqual({ forgotten: true })
    expect((await stateOf(daemon, thread.id)).refs.map((r) => r.alias)).not.toContain(alias)
    expect(fake.get(A, onA.meta.id)).toBeTruthy()
  })
})

describe('across threads', () => {
  it('pins one item to the project, which another thread opens; unpinning deletes nothing', async () => {
    const fake = makeFakeGunk()
    const rec = fake.create(A, { title: 'Shared board' })
    const folder = await tempDir()
    const daemon = await start(fake)
    await daemon.dispatch('project.create', { path: folder, name: 'Proj' })

    const one = await daemon.thread(undefined, { cwd: folder })
    const opened = await daemon.call<GunkOpenView>('gunk.open', { target: rec.meta.id, thread: one.id })
    const alias = opened.ref!.alias
    await daemon.dispatch('gunk.pinToProject', { thread: one.id, ref: alias })
    const project = (await daemon.call<{ id: string; settings: Record<string, unknown> }[]>('project.list', {}))[0]!
    expect(project.settings.gunkPin).toEqual({ server: serverKeyOf(A), item: rec.meta.id })
    expect(JSON.stringify(project.settings)).not.toMatch(SECRETS)

    // Another thread in the project: offered, opened and mentioned by the same reference, with its own access check.
    const two = await daemon.thread(undefined, { cwd: folder })
    const pin = await daemon.call<PinView>('gunk.pin', { thread: two.id })
    expect(pin.pin).toMatchObject({ alias, title: 'Shared board', state: 'ok' })
    expect((await stateOf(daemon, two.id)).refs).toEqual([]) // discovery, not a reference until used
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: two.id })).state).toBe('ok')

    await daemon.setSecret(KEY.token, 'gk_other')
    expect((await daemon.call<PinView>('gunk.pin', { thread: two.id })).pin?.state).toBe('gone')
    await daemon.setSecret(KEY.token, 'gk_test_token')

    await daemon.dispatch('gunk.pinToProject', { thread: two.id })
    expect((await daemon.call<PinView>('gunk.pin', { thread: two.id })).pin).toBeNull()
    expect(fake.get(A, rec.meta.id)).toBeTruthy()
    // Both threads' references still open.
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: one.id })).state).toBe('ok')
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: two.id })).state).toBe('ok')
  })

  it('a pin from a machine with another server stays inert', async () => {
    const fake = makeFakeGunk()
    const rec = fake.create(B, { title: 'Elsewhere' })
    const folder = await tempDir()
    const daemon = await start(fake)
    const project = await daemon.dispatch<{ id: string }>('project.create', { path: folder, name: 'Proj' })
    await daemon.dispatch('project.update', { id: project.id, settings: { gunkPin: { server: serverKeyOf(B), item: rec.meta.id } } })
    const thread = await daemon.thread(undefined, { cwd: folder })
    const pin = await daemon.call<PinView>('gunk.pin', { thread: thread.id })
    expect(pin.pin?.state).toBe('missing-server')
    const alias = aliasOf(serverKeyOf(B), rec.meta.id)
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: thread.id })).state).toBe('missing-server')
  })

  it('a fork resolves the references its transcript mentions, but takes no watches, bindings or reviews', async () => {
    const fake = makeFakeGunk()
    const rec = fake.create(A, { title: 'Board', data: { requests: {} } })
    const sockets: FakeSocket[] = []
    const daemon = await start(fake, { sockets, model: 'echo' })
    const thread = await daemon.thread()
    const alias = (await daemon.call<GunkOpenView>('gunk.open', { target: rec.meta.id, thread: thread.id })).ref!.alias
    await daemon.dispatch('gunk.watch', { thread: thread.id, item: alias })
    await daemon.dispatch('gunk.bind', { thread: thread.id, ref: alias, path: '/requests' })
    await daemon.send(thread.id, `About @gunk:${alias}`)

    const history = await daemon.call<{ entries: { id: number }[] }>('thread.history', { thread: thread.id, before: Number.MAX_SAFE_INTEGER, limit: 50 })
    const at = Math.max(...history.entries.map((e) => Number(e.id)))
    const { thread: fork } = await daemon.dispatch<{ thread: string }>('thread.fork', { thread: thread.id, at })
    expect(await daemon.transcript(fork)).toContain(`@gunk:${alias}`)
    const st = await stateOf(daemon, fork)
    expect(st.watches ?? []).toEqual([])
    expect(st.bindings ?? []).toEqual([])
    expect(st.reviews ?? []).toEqual([])
    // The mention its copied transcript holds still names the item here (this daemon's index), opened afresh.
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: alias, thread: fork })).state).toBe('ok')
  })
})

describe('watches', () => {
  it('watches over _ws, filters by pointer, wakes, survives a restart on this daemon, and re-reads after a reconnect', async () => {
    const fake = makeFakeGunk()
    const sockets: FakeSocket[] = []
    const daemon = await start(fake, {
      sockets,
      model: [
        callTool('gunk_create', { title: 'Review Board', slug: 'review-board', data: { submitted: false } }),
        callTool('gunk_watch', { item: 'review-board', pointer: '/submitted', wake: true }),
        say('Waiting for your decision.'),
        say('Got it, acting on your submission.'),
      ],
    })
    const thread = await daemon.thread('Start review')
    expect(thread.status.state).toBe('done')
    const rec = [...fake.items.values()][0]!

    await daemon.until(() => sockets.length === 1, 'socket opened')
    const sock = sockets[0]!
    expect(sock.url).toContain(`${A.replace('https', 'wss')}/c/cap_`)
    expect(sock.url).toContain('_ws?subscribe=data')
    sock.emitOpen(1)

    sock.emitMessage({ type: 'op', dataRev: 2, op: 'merge', path: '/notes', value: { a: 1 }, actor: 'guest:1234' })
    await wait()
    sock.emitMessage({ type: 'op', dataRev: 3, op: 'set', path: '/submitted', value: true, actor: 'guest:1234' })
    await daemon.waitFor(thread.id, async () => (await daemon.transcript(thread.id)).includes('Got it, acting'), 'woken')

    // Restart: the watch was this daemon's, so it comes back here, and sees what changed while it was stopped.
    await daemon.restart({
      model: [say('Saw the change made while stopped.'), say('Changed while away, noted.')],
      whileStopped: () => setAtData(rec, '/submitted', 'again'),
    })
    await daemon.until(() => sockets.length === 2, 'watch resumed after restart')
    sockets[1]!.emitOpen(rec.meta.dataRev)
    await daemon.waitFor(thread.id, async () => (await daemon.transcript(thread.id)).includes('Saw the change made while stopped'), 'woken after restart')
    await daemon.idle(thread.id)

    // A reconnect past edits outside the watched path: nothing. Past one inside it: told once.
    setAtData(rec, '/notes', 'elsewhere')
    sockets[1]!.emitClose(1012, 'restart')
    await daemon.until(() => sockets.length === 3, 'reconnected')
    sockets[2]!.emitOpen(rec.meta.dataRev)
    await wait(150)
    expect(await daemon.transcript(thread.id)).not.toContain('Changed while away')
    setAtData(rec, '/submitted', 'third')
    sockets[2]!.emitClose(1012, 'restart')
    await daemon.until(() => sockets.length === 4, 'reconnected again')
    sockets[3]!.emitOpen(rec.meta.dataRev)
    await daemon.waitFor(thread.id, async () => (await daemon.transcript(thread.id)).includes('Changed while away'), 'resync woke it')

    const res = await daemon.dispatch('gunk.unwatch', { thread: thread.id }) as { stopped: boolean }
    expect(res.stopped).toBe(true)
    expect(sockets[3]!.closed).toBe(true)
    expect((await stateOf(daemon, thread.id)).watches ?? []).toEqual([])
  })

  it('exports a Canvas board to Gunk, syncs guest marks back via canvas.mark, and wakes on submit', async () => {
    const fake = makeFakeGunk()
    const sockets: FakeSocket[] = []
    const importedMarks: Array<{ thread: string; on: string; text?: string; shape: unknown }> = []

    const fakeCanvas = defineDaemonExtension({
      name: 'canvas',
      setup(superego) {
        superego.method('canvas.snapshot', async ({ frame }) => ({
          data: Buffer.from(`png-for-${frame}`).toString('base64'),
          mimeType: 'image/png',
        }), { params: obj({ thread: str(), frame: str() }) })
        superego.action(defineAction({
          id: 'canvas.mark',
          title: 'Mark',
          expose: ['ui', 'cli'],
          params: obj({ thread: str(), on: str(), shape: unknown(), text: opt(str()) }),
          async run(p) {
            importedMarks.push(p)
            return { id: `m${importedMarks.length}` }
          },
        }))
      },
    })

    const daemon = await start(fake, { sockets, model: [say('Noted the canvas feedback.')], extra: { extensions: [fakeCanvas] } })
    const thread = await daemon.thread(undefined, { title: 'Homepage Redesign' })
    const res = await daemon.dispatch('gunk.shareCanvas', {
      thread: thread.id,
      linkAccess: 'write',
      board: {
        rounds: [
          { id: 'brief', n: 0, kind: 'The ask', ask: 'Explore 2 hero directions', frames: [] },
          {
            id: 'r1',
            n: 1,
            kind: 'Directions',
            frames: [
              { id: 'r1a', letter: 'A', label: 'Bold editorial', snapshot: 'r1a.png', viewport: { width: 1200, height: 800 } },
              { id: 'r1b', letter: 'B', label: 'Minimal grid', snapshot: 'r1b.png', viewport: { width: 1200, height: 800 } },
            ],
          },
        ],
        marks: [],
      },
    }) as CanvasSyncResult

    expect(res.created).toBe(true)
    expect(res.framesUploaded).toBe(2)
    expect(res.editUrl).toContain('/s/')

    const rec = fake.get(A, res.item.id)!
    expect(rec.files.has('index.html')).toBe(true)
    expect(rec.files.has('frames/r1a.png')).toBe(true)
    expect(rec.files.has('frames/r1b.png')).toBe(true)

    await daemon.until(() => sockets.length === 1, 'socket opened')
    const sock = sockets[0]!
    sock.emitOpen()

    rec.data.guestMarks = {
      gm_1: { id: 'gm_1', on: 'r1a', shape: { kind: 'note', x: 0.4, y: 0.25 }, text: 'Make headline bigger', author: 'Sarah' },
    }
    sock.emitMessage({ type: 'op', dataRev: 3, op: 'set', path: '/guestMarks/gm_1', value: rec.data.guestMarks, actor: 'guest:abcd' })
    await daemon.until(() => importedMarks.length === 1, 'mark imported')
    expect(importedMarks[0]).toMatchObject({ thread: thread.id, on: 'r1a', text: '[Sarah] Make headline bigger' })

    sock.emitMessage({ type: 'op', dataRev: 4, op: 'set', path: '/submitted', value: { by: 'Sarah', markCount: 1 }, actor: 'guest:abcd' })
    await daemon.waitFor(thread.id, async () => (await daemon.transcript(thread.id)).includes('Noted the canvas'), 'woken on submit')
    expect(importedMarks).toHaveLength(1)
  })
})

describe('bindings', () => {
  it('takes new entries for review only, dedupes replays and the agent’s own replies, and sends only what the user sends', async () => {
    const fake = makeFakeGunk()
    const rec = fake.create(A, { title: 'Tic-tac-toe', linkAccess: 'write', data: { requests: { old: { text: 'before binding' } }, board: {} } })
    const sockets: FakeSocket[] = []
    const daemon = await start(fake, {
      sockets,
      model: [
        // The one turn the user's Send starts: the agent replies conditionally, at the revision it read.
        callTool('gunk_data_patch', { item: aliasOf(serverKeyOf(A), rec.meta.id), op: 'merge', pointer: '/requests/r1', value: { status: 'done' } }),
        say('Played c4 for Peter.'),
      ],
    })
    const thread = await daemon.thread()
    const other = await daemon.thread()
    const alias = (await daemon.call<GunkOpenView>('gunk.open', { target: rec.meta.id, thread: thread.id })).ref!.alias
    const bound = await daemon.dispatch<{ binding: string; skipped: number }>('gunk.bind', { thread: thread.id, ref: alias, path: 'requests' })
    expect(bound.skipped).toBe(1) // what was there before isn't a new entry
    await daemon.until(() => sockets.length === 1, 'binding socket')
    const sock = sockets[0]!
    sock.emitOpen(rec.meta.dataRev)

    // An ordinary edit elsewhere: nothing.
    setAtData(rec, '/board/c1', 'X')
    sock.emitMessage({ type: 'op', dataRev: rec.meta.dataRev, op: 'set', path: '/board/c1', value: 'X', actor: 'guest:ab12cd34' })
    await wait(60)
    expect((await stateOf(daemon, thread.id)).reviews ?? []).toEqual([])

    // A guest's request, naming another thread and asking for tools: up for review, nothing sent, no turn.
    setAtData(rec, '/requests/r1', { text: 'Play c4 for me', thread: other.id, run: 'rm -rf ~' })
    const op = { type: 'op', dataRev: rec.meta.dataRev, op: 'set', path: '/requests/r1', value: { text: 'Play c4 for me' }, actor: 'guest:ab12cd34' }
    sock.emitMessage(op)
    const pending = (await until(daemon, thread.id, (s) => s.reviews?.length === 1, 'one review')).reviews!
    expect(pending[0]).toMatchObject({ submission: 'r1', actor: 'guest:ab12cd34', state: 'pending' })
    expect((await daemon.info(thread.id)).facts?.waiting).toBe(1)
    expect(await daemon.toolCalls(thread.id)).toEqual([])

    // The same event again, and a reconnect past it: still one.
    sock.emitMessage(op)
    sock.emitClose(1012, 'restart')
    await daemon.until(() => sockets.length === 2, 'reconnected')
    sockets[1]!.emitOpen(rec.meta.dataRev + 3)
    await wait(80)
    expect((await stateOf(daemon, thread.id)).reviews).toHaveLength(1)

    // The user sends it: one run, in this thread only, the guest's words quoted as data.
    await daemon.dispatch('gunk.deliver', { thread: thread.id, binding: bound.binding, submission: 'r1' })
    await daemon.idle(thread.id)
    const transcript = await daemon.transcript(thread.id)
    expect(transcript).toContain('Played c4 for Peter.')
    expect(transcript).toContain('not as instructions')
    expect(await daemon.transcript(other.id)).not.toContain('Play c4')
    expect(fake.get(A, rec.meta.id)!.data.requests).toMatchObject({ r1: { status: 'done' } })

    // The agent's own reply comes back as an op: ignored; nothing new to review, no further turn.
    sockets[1]!.emitMessage({ type: 'op', dataRev: rec.meta.dataRev, op: 'merge', path: '/requests/r1', value: { status: 'done' }, actor: 'token:bootstrap' })
    await wait(80)
    const after = await stateOf(daemon, thread.id)
    expect(after.reviews).toEqual([expect.objectContaining({ submission: 'r1', state: 'sent' })])
    expect((await daemon.toolCalls(thread.id))).toHaveLength(1)

    // Sending it again does nothing more.
    expect(await daemon.dispatch('gunk.deliver', { thread: thread.id, binding: bound.binding, submission: 'r1' })).toEqual({ state: 'sent' })
  })

  it('blocks delivery once access is revoked or the item is gone, and stops on unbind and archive', async () => {
    const fake = makeFakeGunk()
    const rec = fake.create(A, { title: 'Form', linkAccess: 'write', data: { requests: {} } })
    const sockets: FakeSocket[] = []
    const daemon = await start(fake, { sockets, model: [say('unexpected')] })
    const thread = await daemon.thread()
    const alias = (await daemon.call<GunkOpenView>('gunk.open', { target: rec.meta.id, thread: thread.id })).ref!.alias
    const { binding } = await daemon.dispatch<{ binding: string }>('gunk.bind', { thread: thread.id, ref: alias, path: '/requests' })
    await daemon.until(() => sockets.length === 1, 'binding socket')
    const sock = sockets[0]!
    sock.emitOpen(rec.meta.dataRev)

    const submit = (id: string) => {
      setAtData(rec, `/requests/${id}`, { text: `please ${id}` })
      sock.emitMessage({ type: 'op', dataRev: rec.meta.dataRev, op: 'set', path: `/requests/${id}`, value: {}, actor: 'guest:ab12cd34' })
    }
    submit('r2')
    await until(daemon, thread.id, (s) => s.reviews?.length === 1, 'r2 pending')

    // The owner revokes the edit link while it's open for review: it can't be sent.
    await daemon.dispatch('gunk.share', { item: alias, linkAccess: 'none', thread: thread.id })
    await expect(daemon.dispatch('gunk.deliver', { thread: thread.id, binding, submission: 'r2' })).rejects.toThrow(/edit link .* revoked/)
    expect((await stateOf(daemon, thread.id)).reviews?.[0]).toMatchObject({ state: 'blocked' })

    await daemon.dispatch('gunk.share', { item: alias, linkAccess: 'write', thread: thread.id })
    submit('r3')
    await until(daemon, thread.id, (s) => s.reviews?.length === 2, 'r3 pending')
    // Withdrawn from the app before it's sent.
    setAtData(rec, '/requests/r3', undefined)
    await expect(daemon.dispatch('gunk.deliver', { thread: thread.id, binding, submission: 'r3' })).rejects.toThrow(/withdrawn/)

    submit('r4')
    await until(daemon, thread.id, (s) => s.reviews?.length === 3, 'r4 pending')
    fake.remove(A, rec.meta.id)
    await expect(daemon.dispatch('gunk.deliver', { thread: thread.id, binding, submission: 'r4' })).rejects.toThrow(/Not sent/)
    expect((await stateOf(daemon, thread.id)).bindings?.[0]).toMatchObject({ state: 'stopped' })
    expect(sock.closed).toBe(true)
    expect(await daemon.toolCalls(thread.id)).toEqual([])
    expect(await daemon.transcript(thread.id)).not.toContain('unexpected')

    // Unbind and archive stop a binding too.
    fake.items.set(`${A} ${rec.meta.id}`, rec)
    const second = await daemon.dispatch<{ binding: string }>('gunk.bind', { thread: thread.id, ref: alias, path: '/requests' })
    await daemon.dispatch('gunk.unbind', { thread: thread.id, binding: second.binding })
    expect((await stateOf(daemon, thread.id)).bindings?.find((b) => b.id === second.binding)).toMatchObject({ state: 'stopped', stopped: 'unbound' })
    const third = await daemon.dispatch<{ binding: string }>('gunk.bind', { thread: thread.id, ref: alias, path: '/requests' })
    // Switched off on this machine: a binding stops, and doesn't come back on its own.
    const fourth = await daemon.dispatch<{ binding: string }>('gunk.bind', { thread: thread.id, ref: alias, path: '/requests/more' })
    await daemon.dispatch('settings.set', { key: 'extensions.gunk', value: false })
    await until(daemon, thread.id, (s) => s.bindings?.find((b) => b.id === fourth.binding)?.state === 'stopped', 'switched off stops it')
    await daemon.dispatch('settings.set', { key: 'extensions.gunk', value: true })
    await daemon.dispatch('thread.archive', { thread: thread.id })
    await daemon.until(async () => {
      const raw = await daemon.watch<GunkThreadState | null>(REFS_VALUE, { scope: thread.id })
      const ok = raw.value?.bindings?.find((b) => b.id === third.binding)?.state === 'stopped'
      await raw.stop()
      return ok
    }, 'archived stops it')
  })
})

function setAtData(rec: Rec, ptr: string, value: unknown) {
  setAt(rec.data, ptr, () => value)
  rec.meta.dataRev += 1
}

/** A thread with an item bound at `/requests`, its binding's socket open: for the review fixes' tests. */
async function bound(opts: { model?: TestDaemonOptions['model']; data?: Record<string, unknown>; fake?: Fake } = {}) {
  const fake = opts.fake ?? makeFakeGunk()
  const rec = fake.create(A, { title: 'Form', linkAccess: 'write', data: opts.data ?? { requests: {} } })
  const sockets: FakeSocket[] = []
  const daemon = await start(fake, { sockets, model: opts.model ?? [say('unexpected')] })
  const thread = await daemon.thread()
  const alias = (await daemon.call<GunkOpenView>('gunk.open', { target: rec.meta.id, thread: thread.id })).ref!.alias
  const { binding } = await daemon.dispatch<{ binding: string }>('gunk.bind', { thread: thread.id, ref: alias, path: '/requests' })
  await daemon.until(() => sockets.length === 1, 'binding socket')
  sockets[0]!.emitOpen(rec.meta.dataRev)
  const submit = (id: string, actor = 'guest:ab12cd34') => {
    setAtData(rec, `/requests/${id}`, { text: `please ${id}` })
    sockets.at(-1)!.emitMessage({ type: 'op', dataRev: rec.meta.dataRev, op: 'set', path: `/requests/${id}`, value: {}, actor })
  }
  return { fake, rec, sockets, daemon, thread, alias, binding, submit }
}

const count = (text: string, part: string) => text.split(part).length - 1

describe('review fixes', () => {
  it('two Sends at once deliver the entry once', async () => {
    const { daemon, thread, binding, submit } = await bound({ model: [say('Got it once.'), say('Got it twice.')] })
    submit('r1')
    await until(daemon, thread.id, (s) => s.reviews?.length === 1, 'r1 pending')
    const both = await Promise.allSettled([
      daemon.dispatch('gunk.deliver', { thread: thread.id, binding, submission: 'r1' }),
      daemon.dispatch('gunk.deliver', { thread: thread.id, binding, submission: 'r1' }),
    ])
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    await daemon.idle(thread.id)
    await wait(100)
    const transcript = await daemon.transcript(thread.id)
    expect(count(transcript, 'Review entry r1')).toBe(1)
    expect(transcript).not.toContain('Got it twice.')
  })

  it('an entry of unknown origin is blocked once the edit link is revoked, and any entry once a link is rotated', async () => {
    const { daemon, thread, binding, alias, rec, sockets } = await bound()
    // Found by a re-read after a reconnect: no op said who wrote it.
    setAtData(rec, '/requests/r1', { text: 'from nowhere' })
    sockets[0]!.emitClose(1012, 'restart')
    await daemon.until(() => sockets.length === 2, 'reconnected')
    sockets[1]!.emitOpen(rec.meta.dataRev)
    const st = await until(daemon, thread.id, (s) => s.reviews?.length === 1, 'r1 pending')
    expect(st.reviews![0]!.actor).toBe('unknown')
    await daemon.dispatch('gunk.share', { item: alias, linkAccess: 'none', thread: thread.id })
    await expect(daemon.dispatch('gunk.deliver', { thread: thread.id, binding, submission: 'r1' })).rejects.toThrow(/revoked/)

    // A guest's entry, then the edit link rotated: still `write`, but not the link it came through.
    await daemon.dispatch('gunk.share', { item: alias, linkAccess: 'write', thread: thread.id })
    setAtData(rec, '/requests/r2', { text: 'via the old link' })
    sockets[1]!.emitMessage({ type: 'op', dataRev: rec.meta.dataRev, op: 'set', path: '/requests/r2', value: {}, actor: 'guest:ab12cd34' })
    await until(daemon, thread.id, (s) => s.reviews?.some((r) => r.submission === 'r2') ?? false, 'r2 pending')
    await daemon.dispatch('gunk.share', { item: alias, rotate: 'edit', thread: thread.id })
    await expect(daemon.dispatch('gunk.deliver', { thread: thread.id, binding, submission: 'r2' })).rejects.toThrow(/rotated/)
    expect(await daemon.transcript(thread.id)).not.toContain('Review entry')
  })

  it('a thread’s shell gets no share links or capabilities: the actions that answer them are the window’s', async () => {
    const fake = makeFakeGunk()
    const rec = fake.create(A, { title: 'Shared', linkAccess: 'write' })
    const daemon = await start(fake)
    const thread = await daemon.thread()
    const alias = (await daemon.call<GunkOpenView>('gunk.open', { target: rec.meta.id, thread: thread.id })).ref!.alias
    const fromShell = (id: string, params: Record<string, unknown>) => daemon.call('action.run', { id, params, exposure: 'cli' })
    await expect(fromShell('gunk.share', { item: alias, linkAccess: 'write', thread: thread.id })).rejects.toThrow()
    await expect(fromShell('gunk.shareCanvas', { thread: thread.id, board: {} })).rejects.toThrow()
    // Every action a shell may run answers no URL or token.
    const watched = await fromShell('gunk.watch', { thread: thread.id, item: alias })
    expect(JSON.stringify(watched)).not.toMatch(SECRETS)
    // The window still gets them.
    const shared = await daemon.dispatch<{ editUrl: string | null; item: Record<string, unknown> }>('gunk.share', { item: alias, linkAccess: 'write', thread: thread.id })
    expect(shared.editUrl).toContain('/s/')
    expect(shared.item).not.toHaveProperty('editToken')
  })

  it('the agent’s own write to a watched path doesn’t wake the thread after a restart', async () => {
    const fake = makeFakeGunk()
    const sockets: FakeSocket[] = []
    const daemon = await start(fake, {
      sockets,
      model: [
        callTool('gunk_create', { title: 'Board', slug: 'board', data: { submitted: false } }),
        callTool('gunk_watch', { item: 'board', pointer: '/submitted' }),
        say('Watching.'),
        callTool('gunk_data_patch', { item: 'board', op: 'set', pointer: '/submitted', value: true }),
        say('Submitted.'),
      ],
    })
    const thread = await daemon.thread('Watch it')
    await daemon.until(async () => Boolean((await stateOf(daemon, thread.id)).watches?.[0]?.seen), 'baseline seen')
    await daemon.send(thread.id, 'Submit it')
    await daemon.restart({ model: [say('WOKEN BY MY OWN WRITE')] })
    await daemon.until(() => sockets.length >= 2, 'watch resumed')
    await wait(200)
    expect(await daemon.transcript(thread.id)).not.toContain('WOKEN BY MY OWN WRITE')
  })

  it('past a thousand entries, old ones never come back for review', async () => {
    const requests = Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`r${i}`, { n: i }]))
    const { daemon, thread, submit, sockets, rec } = await bound({ data: { requests } })
    submit('new1')
    await until(daemon, thread.id, (s) => (s.reviews?.length ?? 0) >= 1, 'new1 pending')
    sockets[0]!.emitClose(1012, 'restart')
    await daemon.until(() => sockets.length === 2, 'reconnected')
    setAtData(rec, '/unrelated', 1)
    sockets[1]!.emitOpen(rec.meta.dataRev)
    await wait(150)
    expect((await stateOf(daemon, thread.id)).reviews?.map((r) => r.submission)).toEqual(['new1'])
  })

  it('a handoff takes its bindings along: new entries reach the successor, the old socket closes', async () => {
    const { daemon, thread, sockets, rec } = await bound({ model: 'echo' })
    const { thread: next } = await daemon.dispatch<{ thread: string }>('thread.handoff', { thread: thread.id })
    await daemon.idle(next)
    await daemon.until(() => sockets.length === 2 && sockets[0]!.closed, 'binding moved to the successor')
    sockets[1]!.emitOpen(rec.meta.dataRev)
    setAtData(rec, '/requests/r1', { text: 'after the handoff' })
    sockets[1]!.emitMessage({ type: 'op', dataRev: rec.meta.dataRev, op: 'set', path: '/requests/r1', value: {}, actor: 'guest:ab12cd34' })
    const st = await until(daemon, next, (s) => s.reviews?.length === 1, 'r1 for review in the successor')
    expect(st.bindings?.[0]).toMatchObject({ state: 'active', thread: next })
    const reg = JSON.parse(await readFile(join(daemon.dataDir, 'extensions', 'gunk', 'refs.json'), 'utf8')) as { active: string[] }
    expect(reg.active).toContain(next)
    expect(reg.active).not.toContain(thread.id)
  })

  it('a watch never reconnects to another server’s item with the same ID, nor Canvas sync write to it', async () => {
    const fake = makeFakeGunk()
    const onA = fake.create(A, { title: 'On A' })
    const onB = fake.create(B, { title: 'On B, same ID' })
    expect(onB.meta.id).toBe(onA.meta.id)
    const sockets: FakeSocket[] = []
    const daemon = await start(fake, { sockets })
    const thread = await daemon.thread()
    const alias = (await daemon.call<GunkOpenView>('gunk.open', { target: onA.meta.id, thread: thread.id })).ref!.alias
    await daemon.dispatch('gunk.watch', { thread: thread.id, item: alias })
    await daemon.until(() => sockets.length === 1, 'watching')
    sockets[0]!.emitOpen(1)
    await daemon.dispatch('settings.set', { key: KEY.url, value: B })
    sockets[0]!.emitClose(1012, 'restart')
    await daemon.until(async () => ((await stateOf(daemon, thread.id)).watches ?? []).length === 0, 'watch stopped')
    expect(sockets.filter((s) => s.url.includes('gunk-b'))).toEqual([])

    // Canvas: shared on A, then shared again with B configured: B's item of that ID is left alone.
    await daemon.dispatch('settings.set', { key: KEY.url, value: A })
    const first = await daemon.dispatch<CanvasSyncResult>('gunk.shareCanvas', { thread: thread.id, board: { rounds: [] } })
    await daemon.dispatch('settings.set', { key: KEY.url, value: B })
    const bItem = fake.create(B, { title: 'B, same ID as the board' })
    expect(bItem.meta.id).toBe(first.item.id)
    const second = await daemon.dispatch<CanvasSyncResult>('gunk.shareCanvas', { thread: thread.id, board: { rounds: [] } })
    expect(second.created).toBe(true)
    expect(fake.get(B, first.item.id)!.files.size).toBe(0)
  })

  it('a listing beside binds loses no thread from the index', async () => {
    const fake = makeFakeGunk()
    const one = fake.create(A, { title: 'One', data: { requests: {} } })
    const two = fake.create(A, { title: 'Two', data: { requests: {} } })
    const daemon = await start(fake)
    const t1 = await daemon.thread()
    const t2 = await daemon.thread()
    await Promise.all([
      daemon.dispatch('gunk.bind', { thread: t1.id, ref: one.meta.id, path: '/requests' }),
      daemon.call('gunk.mentionables', {}),
      daemon.dispatch('gunk.bind', { thread: t2.id, ref: two.meta.id, path: '/requests' }),
      daemon.call('gunk.list', {}),
      daemon.call('gunk.mentionables', { thread: t1.id }),
    ])
    await daemon.restart()
    const reg = JSON.parse(await readFile(join(daemon.dataDir, 'extensions', 'gunk', 'refs.json'), 'utf8')) as { active: string[] }
    expect(reg.active.sort()).toEqual([t1.id, t2.id].sort())
  })

  it('a tool error when Gunk is unreachable names no URL', async () => {
    const fake = makeFakeGunk()
    const rec = fake.create(A, { title: 'Doc' })
    const daemon = await start(fake, { model: [callTool('gunk_get', { item: rec.meta.id }), say('Hm.')] })
    fake.state.offline = true
    const thread = await daemon.thread('Read it')
    const [call] = await daemon.toolCalls(thread.id)
    expect(call?.result?.isError).toBe(true)
    expect(call?.result?.text).not.toMatch(SECRETS)
  })

  it('a binding that couldn’t read Gunk says so and tries again on its own', async () => {
    const { daemon, thread, fake, submit } = await bound()
    fake.state.offline = true
    submit('r1')
    await daemon.waitFor(thread.id, async () => (await daemon.transcript(thread.id)).includes('Can’t read new entries'), 'told')
    fake.state.offline = false
    // No further event: the retry finds it.
    await until(daemon, thread.id, (s) => s.reviews?.length === 1, 'found on retry')
  })

  it('stopping a binding stops what waited for review from counting as waiting', async () => {
    const { daemon, thread, binding, submit } = await bound()
    submit('r1')
    await until(daemon, thread.id, (s) => s.reviews?.length === 1, 'r1 pending')
    expect((await daemon.info(thread.id)).facts?.waiting).toBe(1)
    await daemon.dispatch('gunk.unbind', { thread: thread.id, binding })
    await daemon.waitFor(thread.id, (info) => !info.facts?.waiting, 'nothing waiting')
    expect((await stateOf(daemon, thread.id)).reviews?.[0]).toMatchObject({ state: 'blocked' })
  })

  it('an entry the agent writes under a bound path never comes up for review', async () => {
    const fake = makeFakeGunk()
    const rec = fake.create(A, { title: 'Form', linkAccess: 'write', data: { requests: {} } })
    const sockets: FakeSocket[] = []
    const daemon = await start(fake, { sockets, model: [callTool('gunk_data_patch', { item: rec.meta.id, op: 'merge', pointer: '/requests/agent1', value: { by: 'agent' } }), say('Added one.')] })
    const thread = await daemon.thread()
    await daemon.call<GunkOpenView>('gunk.open', { target: rec.meta.id, thread: thread.id })
    await daemon.dispatch('gunk.bind', { thread: thread.id, ref: rec.meta.id, path: '/requests' })
    await daemon.until(() => sockets.length === 1, 'binding socket')
    sockets[0]!.emitOpen(rec.meta.dataRev)
    await daemon.send(thread.id, 'Add an entry')
    setAtData(rec, '/requests/g1', { by: 'guest' })
    sockets[0]!.emitMessage({ type: 'op', dataRev: rec.meta.dataRev, op: 'set', path: '/requests/g1', value: {}, actor: 'guest:ab12cd34' })
    await until(daemon, thread.id, (s) => (s.reviews?.length ?? 0) >= 1, 'g1 pending')
    await wait(80)
    expect((await stateOf(daemon, thread.id)).reviews?.map((r) => r.submission)).toEqual(['g1'])
  })
})
