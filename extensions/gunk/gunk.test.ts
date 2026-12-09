// Daemon tests for the gunk extension: URL & pointer matching, HTTP client, agent tools, thread facts, share,
// live _ws watch + pointer filtering + waking notice, @gunk: mention resolver, and history/restore.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defineAction, defineDaemonExtension, obj, opt, str, unknown } from 'superego'
import { callTool, say, testDaemon, type TestDaemon } from 'superego/testing'
import { extractJsonPatch, gunkExtension } from './daemon.ts'
import { KEY, parseGunkUrl, pointerMatches, type CanvasSyncResult, type GunkItemMeta, type ThreadFacts } from './shared.ts'
import type { WebSocketLike } from './watch.ts'

let daemon: TestDaemon | undefined
const dirs: string[] = []

afterEach(async () => {
  await daemon?.close()
  daemon = undefined
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'gunk-ext-test-'))
  dirs.push(dir)
  return dir
}

class FakeSocket implements WebSocketLike {
  onopen: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  closed = false
  readonly url: string
  constructor(url: string) {
    this.url = url
  }
  emitOpen() {
    this.onopen?.({})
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

function makeFakeGunk() {
  const items = new Map<string, { meta: GunkItemMeta; body: string; data: Record<string, unknown>; files: Map<string, Uint8Array> }>()
  let seq = 0

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const method = (init?.method ?? 'GET').toUpperCase()
    const auth = new Headers(init?.headers).get('authorization')
    if (auth !== 'Bearer gk_test_token') {
      return Response.json({ error: { code: 'unauthorized', message: 'bad token' } }, { status: 401 })
    }

    if (method === 'GET' && url.pathname === '/api/items') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase()
      const rows = [...items.values()]
        .map((r) => r.meta)
        .filter((m) => !q || m.title.toLowerCase().includes(q) || (m.slug ?? '').toLowerCase().includes(q))
      return Response.json({ items: rows, cursor: null })
    }

    if (method === 'POST' && url.pathname === '/api/items') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      const id = `01TESTITEM000000000000000${++seq}`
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
      items.set(id, {
        meta,
        body: String(body.body ?? ''),
        data: (body.data as Record<string, unknown> | undefined) ?? {},
        files: new Map(),
      })
      return Response.json({
        item: meta,
        viewUrl: meta.viewToken ? `${url.origin}/s/${meta.viewToken}/` : null,
        editUrl: meta.editToken ? `${url.origin}/s/${meta.editToken}/` : null,
      })
    }

    const m = /^\/api\/items\/([^/]+)(.*)$/.exec(url.pathname)
    if (!m) return Response.json({ error: { code: 'not_found', message: 'not found' } }, { status: 404 })
    const itemId = decodeURIComponent(m[1]!)
    const rest = m[2] ?? ''
    const rec = items.get(itemId) ?? [...items.values()].find((r) => r.meta.slug === itemId)
    if (!rec) return Response.json({ error: { code: 'not_found', message: `no item ${itemId}` } }, { status: 404 })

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

    if (method === 'POST' && rest === '/open') {
      return Response.json({
        url: `${url.origin}/c/cap_${rec.meta.id}_v${rec.meta.accessVersion}/`,
        expiresAt: '2026-01-01T01:00:00Z',
        role: 'write',
      })
    }

    if (method === 'GET' && rest === '/history') {
      return Response.json([
        { id: 1, createdAt: '2026-01-01T00:00:00Z', textRev: 1, dataRev: 1, actor: 'owner', preview: 'Initial' },
      ])
    }

    if (method === 'POST' && rest === '/restore') {
      rec.meta.textRev += 1
      rec.meta.dataRev += 1
      return Response.json({ textRev: rec.meta.textRev, dataRev: rec.meta.dataRev })
    }

    if (method === 'POST' && rest === '/share') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { linkAccess?: GunkItemMeta['linkAccess'] }
      if (body.linkAccess) {
        rec.meta.linkAccess = body.linkAccess
        rec.meta.accessVersion += 1
        rec.meta.viewToken = body.linkAccess === 'none' ? null : `${rec.meta.id}.view${rec.meta.accessVersion}`
        rec.meta.editToken = body.linkAccess === 'write' ? `${rec.meta.id}.edit${rec.meta.accessVersion}` : null
      }
      return Response.json({
        item: rec.meta,
        viewUrl: rec.meta.viewToken ? `${url.origin}/s/${rec.meta.viewToken}/` : null,
        editUrl: rec.meta.editToken ? `${url.origin}/s/${rec.meta.editToken}/` : null,
      })
    }

    if (method === 'POST' && rest === '/text/patch') {
      const { oldText, newText } = JSON.parse(String(init?.body ?? '{}')) as { oldText: string; newText: string }
      if (!rec.body.includes(oldText)) {
        return Response.json({ error: { code: 'conflict', message: 'not found' } }, { status: 409 })
      }
      rec.body = rec.body.replace(oldText, newText)
      rec.meta.textRev += 1
      return Response.json({ textRev: rec.meta.textRev })
    }

    if (rest.startsWith('/data')) {
      const ptr = rest.slice('/data'.length)
      if (method === 'GET') {
        const key = ptr.replace(/^\//, '')
        const val = key ? rec.data[key] : rec.data
        return new Response(JSON.stringify(val ?? null), {
          status: 200,
          headers: { 'Content-Type': 'application/json', ETag: `"d${rec.meta.dataRev}"` },
        })
      }
      if (method === 'PATCH') {
        const patch = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        const key = ptr.replace(/^\//, '')
        if (key) {
          const prev = (rec.data[key] as Record<string, unknown> | undefined) ?? {}
          rec.data[key] = { ...prev, ...patch }
        } else {
          Object.assign(rec.data, patch)
        }
        rec.meta.dataRev += 1
        return Response.json({ dataRev: rec.meta.dataRev })
      }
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
        return Response.json({
          path,
          contentType: 'text/html',
          size: bytes.byteLength,
          etag: '"e1"',
          updatedAt: rec.meta.updatedAt,
        })
      }
      if (method === 'DELETE') {
        rec.files.delete(path)
        rec.meta.fileCount = rec.files.size
        rec.meta.hasIndexHtml = rec.files.has('index.html')
        return new Response(null, { status: 204 })
      }
    }

    return Response.json({ error: { code: 'not_found', message: `unhandled ${method} ${url.pathname}` } }, { status: 404 })
  }

  return { fetchImpl, items }
}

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
})

describe('gunk daemon extension', () => {
  it('creates, edits, shares, and pushes a local folder while recording thread facts', async () => {
    const fake = makeFakeGunk()
    const folder = await tempDir()
    await mkdir(join(folder, 'app'))
    await writeFile(join(folder, 'app', 'index.html'), '<h1>Hello</h1>')
    await writeFile(join(folder, 'app', 'app.js'), 'console.log(1)')

    daemon = await testDaemon({
      extensions: [gunkExtension({ fetch: fake.fetchImpl })],
      model: [
        callTool('gunk_push', { path: 'app', title: 'Demo App', linkAccess: 'read', openPane: false }),
        say('Pushed!'),
      ],
    })
    await daemon.dispatch('settings.set', { key: KEY.url, value: 'https://gunk.work' })
    await daemon.setSecret(KEY.token, 'gk_test_token')

    const thread = await daemon.thread('Push the app', { cwd: folder })
    expect(thread.status.state).toBe('done')

    const createdId = [...fake.items.keys()][0]!
    expect(createdId).toBeTruthy()
    expect(fake.items.get(createdId)!.files.has('index.html')).toBe(true)
    expect(fake.items.get(createdId)!.files.has('app.js')).toBe(true)

    const allFacts = await daemon.facts(thread.id)
    const facts = allFacts.gunk as ThreadFacts | undefined
    expect(facts?.items[0]?.id).toBe(createdId)
    expect(facts?.items[0]?.hasIndexHtml).toBe(true)

    const shared = await daemon.dispatch('gunk.share', { item: createdId, linkAccess: 'write', thread: thread.id }) as {
      item: GunkItemMeta
      editUrl: string | null
    }
    expect(shared.item.linkAccess).toBe('write')
    expect(shared.editUrl).toContain(`/s/${createdId}.edit`)

    const opened = await daemon.call('gunk.open', { item: createdId, thread: thread.id }) as { ownerUrl: string }
    expect(opened.ownerUrl).toContain(`https://gunk.work/c/cap_${createdId}_v2/`)

    const listed = await daemon.call('gunk.list', { q: 'demo' }) as { items: GunkItemMeta[] }
    expect(listed.items).toHaveLength(1)
    expect(listed.items[0]?.id).toBe(createdId)
  })

  it('watches an item over _ws, filters by pointer, wakes the thread, and stops on unwatch', async () => {
    const fake = makeFakeGunk()
    const sockets: FakeSocket[] = []

    daemon = await testDaemon({
      extensions: [
        gunkExtension({
          fetch: fake.fetchImpl,
          wsFactory: (url) => {
            const s = new FakeSocket(url)
            sockets.push(s)
            return s
          },
        }),
      ],
      model: [
        callTool('gunk_create', { title: 'Review Board', slug: 'review-board', data: { submitted: false } }),
        callTool('gunk_watch', { item: 'review-board', pointer: '/submitted', wake: true }),
        say('Waiting for your decision.'),
        // Woken turn:
        say('Got it, acting on your submission.'),
      ],
    })
    await daemon.dispatch('settings.set', { key: KEY.url, value: 'https://gunk.work' })
    await daemon.setSecret(KEY.token, 'gk_test_token')

    const thread = await daemon.thread('Start review')
    expect(thread.status.state).toBe('done')

    // Wait for async capability mint + socket creation
    await new Promise((r) => setTimeout(r, 30))
    expect(sockets.length).toBe(1)
    const sock = sockets[0]!
    expect(sock.url).toContain('wss://gunk.work/c/cap_')
    expect(sock.url).toContain('_ws?subscribe=data')
    sock.emitOpen()

    // Non-matching pointer should be ignored
    sock.emitMessage({ type: 'op', dataRev: 2, op: 'merge', path: '/notes', value: { a: 1 }, actor: 'guest:1234' })
    await new Promise((r) => setTimeout(r, 30))

    // Matching pointer should emit notice & wake thread
    sock.emitMessage({ type: 'op', dataRev: 3, op: 'set', path: '/submitted', value: true, actor: 'guest:1234' })
    const woken = await daemon.idle(thread.id)
    expect(woken.status.state).toBe('done')

    // Stop watching closes the socket
    const res = await daemon.dispatch('gunk.unwatch', { thread: thread.id }) as { stopped: boolean }
    expect(res.stopped).toBe(true)
    expect(sock.closed).toBe(true)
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

    daemon = await testDaemon({
      extensions: [
        fakeCanvas,
        gunkExtension({
          fetch: fake.fetchImpl,
          wsFactory: (url) => {
            const s = new FakeSocket(url)
            sockets.push(s)
            return s
          },
        }),
      ],
      model: [say('Noted the canvas feedback.')],
    })
    await daemon.dispatch('settings.set', { key: KEY.url, value: 'https://gunk.work' })
    await daemon.setSecret(KEY.token, 'gk_test_token')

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

    const rec = fake.items.get(res.item.id)!
    expect(rec.files.has('index.html')).toBe(true)
    expect(rec.files.has('frames/r1a.png')).toBe(true)
    expect(rec.files.has('frames/r1b.png')).toBe(true)

    // Wait for watch socket to connect
    await new Promise((r) => setTimeout(r, 30))
    expect(sockets.length).toBe(1)
    const sock = sockets[0]!
    sock.emitOpen()

    // Simulate a colleague dropping a pin mark in the Gunk Canvas board
    rec.data.guestMarks = {
      gm_1: { id: 'gm_1', on: 'r1a', shape: { kind: 'note', x: 0.4, y: 0.25 }, text: 'Make headline bigger', author: 'Sarah' },
    }
    sock.emitMessage({ type: 'op', dataRev: 2, op: 'set', path: '/guestMarks/gm_1', value: rec.data.guestMarks, actor: 'guest:abcd' })
    await new Promise((r) => setTimeout(r, 40))

    // Imported straight into local Canvas via canvas.mark without waking the agent yet
    expect(importedMarks).toHaveLength(1)
    expect(importedMarks[0]).toMatchObject({
      thread: thread.id,
      on: 'r1a',
      text: '[Sarah] Make headline bigger',
    })

    // Now colleague clicks "Send feedback" -> /submitted wakes the thread
    sock.emitMessage({ type: 'op', dataRev: 3, op: 'set', path: '/submitted', value: { by: 'Sarah', markCount: 1 }, actor: 'guest:abcd' })
    const woken = await daemon.idle(thread.id)
    expect(woken.status.state).toBe('done')
    // Duplicate import is deduplicated
    expect(importedMarks).toHaveLength(1)
  })
})
