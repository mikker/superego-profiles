// The exit tests against real Gunk servers (an isolated `wrangler dev` of each, never yours), with a second, independent
// client on the same items. Skipped unless GUNK_LIVE_A (a server URL), GUNK_LIVE_A_TOKEN (its admin or rw token),
// GUNK_LIVE_A_OTHER (a token of another user, who can't see the first's items), GUNK_LIVE_B and GUNK_LIVE_B_TOKEN (a
// second server) are set. Run:
//
//   GUNK_LIVE_A=http://127.0.0.1:28787 GUNK_LIVE_A_TOKEN=… GUNK_LIVE_A_OTHER=… GUNK_LIVE_B=… GUNK_LIVE_B_TOKEN=… \
//     superego extension test $PWD/gunk.live.test.ts
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { callTool, say, testDaemon, type TestDaemon, type TestDaemonOptions } from 'superego/testing'
import { gunkExtension } from './daemon.ts'
import { serverKeyOf } from './refs.ts'
import { KEY, REFS_VALUE, type GunkOpenView, type GunkThreadState, type PinView } from './shared.ts'

const env = process.env
const A = env.GUNK_LIVE_A ?? ''
const B = env.GUNK_LIVE_B ?? ''
const live = Boolean(A && B && env.GUNK_LIVE_A_TOKEN && env.GUNK_LIVE_A_OTHER && env.GUNK_LIVE_B_TOKEN)
const TA = env.GUNK_LIVE_A_TOKEN ?? ''
const TA_OTHER = env.GUNK_LIVE_A_OTHER ?? ''
const TB = env.GUNK_LIVE_B_TOKEN ?? ''

const daemons: TestDaemon[] = []
const dirs: string[] = []
const sockets: WebSocket[] = []
afterEach(async () => {
  for (const s of sockets.splice(0)) s.close()
  await Promise.all(daemons.splice(0).map((d) => d.close()))
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'gunk-live-'))
  dirs.push(dir)
  return dir
}

/** The test's own client of a server: not the extension's. */
async function api<T>(base: string, token: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return (res.status === 204 ? undefined : await res.json()) as T
}

type Frame = Record<string, unknown>
/** An independent live client (another browser): its frames as they come. */
async function client(url: string): Promise<{ ws: WebSocket; frames: Frame[]; closed: { code?: number }; until: (check: (f: Frame) => boolean, what: string) => Promise<Frame> }> {
  const ws = new WebSocket(url.replace(/^http/, 'ws') + '_ws?subscribe=data')
  sockets.push(ws)
  const frames: Frame[] = []
  const closed: { code?: number } = {}
  const waiters: (() => void)[] = []
  ws.onmessage = (ev) => {
    frames.push(JSON.parse(String(ev.data)) as Frame)
    for (const w of waiters.splice(0)) w()
  }
  ws.onclose = (ev) => {
    closed.code = ev.code
    for (const w of waiters.splice(0)) w()
  }
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve()
    ws.onerror = () => reject(new Error(`can't connect ${url}`))
  })
  const until = async (check: (f: Frame) => boolean, what: string) => {
    const end = Date.now() + 10_000
    for (;;) {
      const found = frames.find(check)
      if (found) return found
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(frames.slice(-5))}`)
      await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 200) })
    }
  }
  await until((f) => f.type === 'hello', 'hello')
  return { ws, frames, closed, until }
}

async function start(model: TestDaemonOptions['model'], reaches?: { label: string; daemon: TestDaemon }[], token = TA) {
  const daemon = await testDaemon({ extensions: [gunkExtension()], model, ...(reaches ? { reaches } : {}) })
  daemons.push(daemon)
  await daemon.dispatch('settings.set', { key: KEY.url, value: A })
  await daemon.setSecret(KEY.token, token)
  return daemon
}

async function stateOf(daemon: TestDaemon, thread: string, check: (s: GunkThreadState) => boolean = () => true, what = 'state') {
  const watched = await daemon.watch<GunkThreadState | null>(REFS_VALUE, { scope: thread })
  const value = await watched.until((v) => v !== null && check(v), what)
  await watched.stop()
  return value!
}

const SECRETS = /https?:\/\/|\/c\/[A-Za-z0-9_-]{20,}|\/s\/|viewToken|editToken|ownerUrl|gk_/

describe.skipIf(!live)('against real Gunk servers', () => {
  it('step 1: push once, close, restart, reopen by reference, attach to a message, one change seen by another client; two servers never collide', async () => {
    const folder = await tempDir()
    await writeFile(join(folder, 'index.html'), '<script src="/_sdk.js"></script><h1>Live board</h1>')
    const daemon = await start([callTool('gunk_push', { path: 'index.html', title: 'Live board' }), say('Pushed.')])
    const thread = await daemon.thread('Push it', { cwd: folder })
    const st = await stateOf(daemon, thread.id, (s) => s.refs.length === 1, 'reference kept')
    const ref = st.refs[0]!
    expect(ref.server).toBe(serverKeyOf(A))

    // Closing the pane leaves the reference; restarting the daemon too.
    await daemon.restart({
      model: [callTool('gunk_data_patch', { item: ref.alias, op: 'merge', pointer: '', value: { greeting: 'hi from the agent' } }), say('Said hi.')],
    })
    const reopened = await daemon.call<GunkOpenView>('gunk.open', { target: ref.alias, thread: thread.id, includeContent: false })
    expect(reopened.state).toBe('ok')

    // Another client, on its own capability, sees the agent's change live.
    const cap = await api<{ url: string }>(A, TA, 'POST', `/api/items/${ref.item}/open`, { role: 'read' })
    const other = await client(cap.url)
    await daemon.send(thread.id, `Say hi in @gunk:${ref.alias}`)
    const op = await other.until((f) => f.type === 'op' && JSON.stringify(f.value).includes('hi from the agent'), 'the change')
    expect(op).toMatchObject({ op: 'merge', path: '' })
    expect((await api<{ greeting: string }>(A, TA, 'GET', `/api/items/${ref.item}/data`)).greeting).toBe('hi from the agent')

    const transcript = await daemon.transcript(thread.id)
    expect(transcript).toContain(`@gunk:${ref.alias}`)
    expect(transcript).not.toMatch(SECRETS)
    expect(JSON.stringify(await stateOf(daemon, thread.id))).not.toMatch(SECRETS)

    // A second server: A's reference never opens there, A's ID isn't B's, and B's item has its own reference.
    const onB = await api<{ item: { id: string } }>(B, TB, 'POST', '/api/items', { title: 'On B' })
    await daemon.dispatch('settings.set', { key: KEY.url, value: B })
    await daemon.setSecret(KEY.token, TB)
    expect(await daemon.call<GunkOpenView>('gunk.open', { target: ref.alias, thread: thread.id })).toMatchObject({ state: 'missing-server' })
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: ref.item, thread: thread.id })).state).toBe('gone')
    const bView = await daemon.call<GunkOpenView>('gunk.open', { target: onB.item.id, thread: thread.id })
    expect(bView.state).toBe('ok')
    expect(bView.ref?.alias).not.toBe(ref.alias)

    // Back on A: denied, unshared, deleted, each said, nothing made in its place.
    await daemon.dispatch('settings.set', { key: KEY.url, value: A })
    await daemon.setSecret(KEY.token, 'gk_not_a_real_token')
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: ref.alias, thread: thread.id })).state).toBe('denied')
    await daemon.setSecret(KEY.token, TA_OTHER)
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: ref.alias, thread: thread.id })).state).toBe('gone')
    await daemon.setSecret(KEY.token, TA)
    const before = (await api<{ items: unknown[] }>(A, TA, 'GET', '/api/items?limit=200')).items.length
    await api(A, TA, 'DELETE', `/api/items/${ref.item}`)
    expect((await daemon.call<GunkOpenView>('gunk.open', { target: ref.alias, thread: thread.id })).state).toBe('gone')
    expect((await api<{ items: unknown[] }>(A, TA, 'GET', '/api/items?limit=200')).items.length).toBe(before - 1)
  })

  it('step 2: a pin made on one daemon opens from another daemon’s thread, with and without access; unpinned, both links still work', async () => {
    const item = await api<{ item: { id: string } }>(A, TA, 'POST', '/api/items', { title: 'Pinned board' })
    const remote = 'https://example.invalid/acme/gunk-pin.git'
    const repo = async () => {
      const dir = await tempDir()
      execFileSync('git', ['init', '-q', dir])
      execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', remote])
      return dir
    }
    const boxFolder = await repo()
    const macFolder = await repo()
    const box = await start('echo')
    const mac = await start('echo', [{ label: 'box', daemon: box }])
    const project = await mac.dispatch<{ id: string }>('project.create', { path: macFolder, name: 'Pins' })
    await box.dispatch('project.create', { path: boxFolder, name: 'Pins' }).catch(() => undefined)

    const t1 = await mac.thread(undefined, { cwd: macFolder })
    const alias = (await mac.call<GunkOpenView>('gunk.open', { target: item.item.id, thread: t1.id })).ref!.alias
    await mac.dispatch('gunk.pinToProject', { thread: t1.id, ref: alias })

    // The pin reaches the other daemon with the project (same id there), naming only the server key and item.
    const t2 = await box.thread(undefined, { cwd: boxFolder })
    await box.until(async () => (await box.call<PinView>('gunk.pin', { thread: t2.id })).pin?.state === 'ok', 'pin synced to the other daemon', 15_000)
    const boxProject = (await box.call<{ id: string; settings: Record<string, unknown> }[]>('project.list', {})).find((p) => p.id === project.id)
    expect(boxProject?.settings.gunkPin).toEqual({ server: serverKeyOf(A), item: item.item.id })
    expect((await box.call<GunkOpenView>('gunk.open', { target: alias, thread: t2.id })).state).toBe('ok')

    // Without access on that machine: inert, said, not a grant.
    await box.setSecret(KEY.token, TA_OTHER)
    expect((await box.call<PinView>('gunk.pin', { thread: t2.id })).pin?.state).toBe('gone')
    expect((await box.call<GunkOpenView>('gunk.open', { target: alias, thread: t2.id })).state).toBe('gone')
    await box.setSecret(KEY.token, TA)

    await box.dispatch('gunk.pinToProject', { thread: t2.id })
    await mac.until(async () => (await mac.call<PinView>('gunk.pin', { thread: t1.id })).pin === null, 'unpin synced back', 15_000)
    expect((await mac.call<GunkOpenView>('gunk.open', { target: alias, thread: t1.id })).state).toBe('ok')
    expect((await box.call<GunkOpenView>('gunk.open', { target: alias, thread: t2.id })).state).toBe('ok')
    await api(A, TA, 'GET', `/api/items/${item.item.id}`)
  })

  it('step 3: a guest’s entry comes up for review; ordinary edits, replays and the agent’s reply start no turn; revoking blocks delivery', async () => {
    const created = await api<{ item: { id: string }; editUrl: string }>(A, TA, 'POST', '/api/items', {
      title: 'Tic-tac-toe', linkAccess: 'write', data: { requests: {}, board: {} },
    })
    const daemon = await start([
      callTool('gunk_data_patch', { item: created.item.id, op: 'merge', pointer: '/requests/r1', value: { status: 'done' } }),
      say('Played c4 for the guest.'),
    ])
    const thread = await daemon.thread()
    const other = await daemon.thread()
    const alias = (await daemon.call<GunkOpenView>('gunk.open', { target: created.item.id, thread: thread.id })).ref!.alias
    const { binding } = await daemon.dispatch<{ binding: string }>('gunk.bind', { thread: thread.id, ref: alias, path: '/requests' })

    const guest = await client(created.editUrl)
    const send = (id: string, op: string, path: string, value: unknown) => guest.ws.send(JSON.stringify({ type: 'op', id, op, path, value }))
    await new Promise((r) => setTimeout(r, 500)) // the binding's socket connects

    send('a', 'set', '/board/c1', 'X') // an ordinary edit
    send('b', 'set', '/requests/r1', { text: 'play c4 for me', thread: other.id, tools: 'run rm -rf ~' })
    const pending = await stateOf(daemon, thread.id, (s) => (s.reviews ?? []).length === 1, 'one entry for review')
    expect(pending.reviews![0]).toMatchObject({ submission: 'r1', state: 'pending' })
    expect(pending.reviews![0]!.actor).toMatch(/^guest:[0-9a-f]{8}$/)
    send('c', 'merge', '/requests/r1', { text: 'play c4 for me, please' }) // the same entry edited: not a new one
    await new Promise((r) => setTimeout(r, 800))
    expect((await stateOf(daemon, thread.id)).reviews).toHaveLength(1)
    expect(await daemon.toolCalls(thread.id)).toEqual([])

    await daemon.dispatch('gunk.deliver', { thread: thread.id, binding, submission: 'r1' })
    await daemon.idle(thread.id)
    await guest.until((f) => f.type === 'op' && JSON.stringify(f.value).includes('done'), 'the agent’s reply')
    await new Promise((r) => setTimeout(r, 800))
    expect(await daemon.toolCalls(thread.id)).toHaveLength(1)
    expect(await daemon.transcript(thread.id)).toContain('Played c4 for the guest.')
    expect(await daemon.transcript(other.id)).not.toContain('play c4')

    send('d', 'set', '/requests/r2', { text: 'and another' })
    await stateOf(daemon, thread.id, (s) => (s.reviews ?? []).some((r) => r.submission === 'r2'), 'r2 for review')
    await daemon.dispatch('gunk.share', { item: alias, linkAccess: 'none', thread: thread.id })
    await guest.until(() => guest.closed.code !== undefined, 'guest fenced').catch(() => undefined)
    expect(guest.closed.code).toBe(4003)
    await expect(daemon.dispatch('gunk.deliver', { thread: thread.id, binding, submission: 'r2' })).rejects.toThrow(/revoked/)
    expect(await daemon.toolCalls(thread.id)).toHaveLength(1)
    expect(await daemon.transcript(thread.id)).not.toMatch(SECRETS)
  })
})
