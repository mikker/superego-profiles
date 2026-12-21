// @vitest-environment happy-dom
// UI tests for the gunk extension: item browser, App/Doc/Data/History tabs, share mode toggle, and watch toggle.
import { afterEach, describe, expect, it } from 'vitest'
import { mountUi, testDaemon, type TestDaemon, type TestWindow } from 'superego/testing'
import { gunkExtension } from './daemon.ts'
import ui from './ui.tsx'
import { KEY, PANE, REFS_VALUE, type GunkItemMeta, type GunkOpenView, type GunkThreadState } from './shared.ts'
import type { WebSocketLike } from './watch.ts'

let daemon: TestDaemon | undefined
let window: TestWindow | undefined

afterEach(async () => {
  await window?.unmount()
  await daemon?.close()
  window = daemon = undefined
})

class StubSocket implements WebSocketLike {
  onopen: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  constructor() {
    queueMicrotask(() => this.onopen?.({}))
  }
  close(code = 1000, reason = '') {
    this.onclose?.({ code, reason })
  }
}

function makeFakeFetch(): typeof fetch {
  const meta: GunkItemMeta = {
    id: '01UIITEM000000000000000001',
    slug: 'triage',
    title: 'Triage Board',
    tags: ['ops'],
    linkAccess: 'none',
    viewToken: null,
    editToken: null,
    accessVersion: 1,
    pinned: false,
    expiresAt: null,
    textRev: 3,
    dataRev: 5,
    hasIndexHtml: true,
    fileCount: 1,
    totalBytes: 42,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }

  return async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const method = (init?.method ?? 'GET').toUpperCase()
    if (new Headers(init?.headers).get('authorization') !== 'Bearer gk_ui_token') {
      return Response.json({ error: { code: 'unauthorized', message: 'bad token' } }, { status: 401 })
    }
    if (method === 'GET' && url.pathname === '/api/items') {
      return Response.json({ items: [meta], cursor: null })
    }
    if (method === 'GET' && url.pathname === `/api/items/${meta.id}`) {
      return Response.json({
        item: meta,
        body: '# Triage Notes\n\nAll systems **nominal**.',
        data: { submitted: false, count: 3 },
        files: [{ path: 'index.html', contentType: 'text/html', size: 42, etag: '"e1"', updatedAt: meta.updatedAt }],
      })
    }
    if (method === 'POST' && url.pathname === `/api/items/${meta.id}/open`) {
      return Response.json({
        url: `https://gunk.work/c/cap_v${meta.accessVersion}/`,
        expiresAt: '2026-01-01T01:00:00Z',
        role: 'write',
      })
    }
    if (method === 'GET' && url.pathname === `/api/items/${meta.id}/history`) {
      return Response.json([
        { id: 7, createdAt: '2026-01-01T00:00:00Z', textRev: 2, dataRev: 4, actor: 'owner', preview: 'Earlier snapshot' },
      ])
    }
    if (method === 'POST' && url.pathname === `/api/items/${meta.id}/share`) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { linkAccess?: GunkItemMeta['linkAccess'] }
      if (body.linkAccess) {
        meta.linkAccess = body.linkAccess
        meta.accessVersion += 1
        meta.viewToken = body.linkAccess === 'none' ? null : `${meta.id}.v${meta.accessVersion}`
        meta.editToken = body.linkAccess === 'write' ? `${meta.id}.e${meta.accessVersion}` : null
      }
      return Response.json({
        item: meta,
        viewUrl: meta.viewToken ? `https://gunk.work/s/${meta.viewToken}/` : null,
        editUrl: meta.editToken ? `https://gunk.work/s/${meta.editToken}/` : null,
      })
    }
    return Response.json({ error: { code: 'not_found', message: 'not found' } }, { status: 404 })
  }
}

describe('gunk UI pane', () => {
  it('browses items, opens one, switches App/Doc/Data/History tabs, and toggles sharing and watching', async () => {
    daemon = await testDaemon({
      extensions: [gunkExtension({ fetch: makeFakeFetch(), wsFactory: () => new StubSocket() })],
    })
    await daemon.dispatch('settings.set', { key: KEY.url, value: 'https://gunk.work' })
    await daemon.setSecret(KEY.token, 'gk_ui_token')

    const thread = await daemon.thread()
    window = await mountUi({ machines: [daemon], extensions: [ui], select: { thread: thread.id } })

    // Open with no item -> browser list
    const pane = await window.render({ pane: { kind: PANE }, thread: thread.id })
    await window.until(() => pane.text().includes('Triage Board'), 'browser listed item')
    await pane.click('Triage Board')

    // App tab iframe
    await window.until(() => Boolean(pane.find('iframe.gunk-pane__frame')), 'iframe rendered')
    const iframe = pane.find('iframe.gunk-pane__frame') as HTMLIFrameElement
    expect(iframe.src).toBe('https://gunk.work/c/cap_v1/')

    await pane.click('Doc')
    await window.until(() => pane.text().includes('Triage Notes'), 'doc rendered')

    await pane.click('Data')
    await window.until(() => pane.text().includes('"count": 3'), 'data rendered')

    await pane.click('History')
    await window.until(() => pane.text().includes('Earlier snapshot'), 'history rendered')

    await pane.click('App')
    await pane.click('Watch')
    await window.until(() => pane.text().includes('Watching'), 'watch enabled')

    await pane.click('Write')
    await window.until(() => pane.text().includes('Copy edit link'), 'switched to write')
    const refreshed = pane.find('iframe.gunk-pane__frame') as HTMLIFrameElement
    expect(refreshed.src).toBe('https://gunk.work/c/cap_v2/')

    // Back to the browser: the item is now this thread's reference, to open or forget.
    await pane.click('All items')
    await window.until(() => pane.text().includes('In this thread'), 'thread references listed')
    expect(pane.text()).toMatch(/g_[a-z2-7]{8}/)
  })

  it('shows why a reference can’t open, keeps it until forgotten, and offers references to @', async () => {
    daemon = await testDaemon({
      extensions: [gunkExtension({ fetch: makeFakeFetch(), wsFactory: () => new StubSocket() })],
    })
    await daemon.dispatch('settings.set', { key: KEY.url, value: 'https://gunk.work' })
    await daemon.setSecret(KEY.token, 'gk_ui_token')
    const thread = await daemon.thread()
    const opened = await daemon.call<GunkOpenView>('gunk.open', { target: '01UIITEM000000000000000001', thread: thread.id })
    const alias = opened.ref!.alias

    window = await mountUi({ machines: [daemon], extensions: [ui], select: { thread: thread.id } })
    const source = window.registry.mentions.find((m) => m.kind === 'gunk')!
    const machine = window.machines[0]!.entry
    const offered = await source.list!({ machine, cwd: thread.cwd, thread: thread.id } as never, { signal: new AbortController().signal } as never)
    expect(offered.map((o) => o.id)).toEqual([alias])

    // The server now says it's gone (or this token can't see it): the pane says so, and makes nothing new.
    await daemon.setSecret(KEY.token, 'gk_nobody')
    const pane = await window.render({ pane: { kind: PANE, params: { ref: alias } }, thread: thread.id })
    await window.until(() => pane.text().includes('No access'), 'denied state')
    expect(pane.text()).toContain('Triage Board')
    await pane.click('Forget')
    const refs = await daemon.watch<GunkThreadState | null>(REFS_VALUE, { scope: thread.id })
    await refs.until((v) => v !== null && v.refs.length === 0, 'reference forgotten')
    await refs.stop()
  })
})
