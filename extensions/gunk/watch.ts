// WebSocket watcher for Gunk items: one _ws connection per (thread, key), bound to this daemon. Re-mints owner
// capabilities on close/fencing (4003), filters events by JSON pointer, and after a reconnect compares the `hello`
// revision with the last one seen, so changes made while it was away come up as a `resync` to re-read.
import { GunkApiError, type GunkClient } from './client.ts'
import { pointerMatches, type WatchEntry } from './shared.ts'

export type WebSocketLike = {
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: unknown }) => void) | null
  onclose: ((ev: { code?: number; reason?: string }) => void) | null
  onerror: ((ev: unknown) => void) | null
  close(code?: number, reason?: string): void
}

export type WebSocketFactory = (url: string) => WebSocketLike

export type WatchEvent =
  | { kind: 'data'; item: string; title: string; op: string; path: string; dataRev: number; actor: string; value?: unknown }
  | { kind: 'text'; item: string; title: string; textRev: number; actor: string }
  | { kind: 'resync'; item: string; title: string; fromRev: number; dataRev: number }
  | { kind: 'gone'; item: string; title: string; reason: string; status: 'denied' | 'gone' | 'missing-server' }

export type StartWatchOpts = {
  threadId: string
  /** What it's kept by in the thread: the item's ID unless given (a binding's watch has its own). */
  key?: string
  item: string
  /** The data revision already seen, if any: a `hello` past it says changes were missed. */
  sinceRev?: number
  title: string
  pointer: string | null
  wake: boolean
  onText: boolean
  onData: boolean
  inline?: boolean
  quickPrompt?: string | null
  getClient: () => Promise<GunkClient>
  onEvent: (entry: WatchEntry, event: WatchEvent) => void
  onChange: () => void
  signal: AbortSignal
  wsFactory?: WebSocketFactory
}

const CLOSE_NOT_FOUND = 4004
const INITIAL_BACKOFF_MS = 500
const MAX_BACKOFF_MS = 10_000

type ActiveWatch = {
  entry: WatchEntry
  stop: () => void
}

export class WatchManager {
  private readonly byThread = new Map<string, Map<string, ActiveWatch>>()

  /** A thread's watches, with each one's key. */
  list(threadId: string): (WatchEntry & { key: string })[] {
    const map = this.byThread.get(threadId)
    if (!map) return []
    return [...map.entries()].map(([key, w]) => ({ ...w.entry, key }))
  }

  has(threadId: string, key: string): boolean {
    return this.byThread.get(threadId)?.has(key) ?? false
  }

  start(opts: StartWatchOpts): WatchEntry {
    const key = opts.key ?? opts.item
    this.stop(opts.threadId, key)
    const entry: WatchEntry = {
      item: opts.item,
      title: opts.title,
      pointer: opts.pointer,
      wake: opts.wake,
      onText: opts.onText,
      onData: opts.onData,
      ...(opts.inline ? { inline: true } : {}),
      ...(opts.quickPrompt ? { quickPrompt: opts.quickPrompt } : {}),
      status: 'connecting',
    }

    let closed = false
    let ws: WebSocketLike | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let backoff = INITIAL_BACKOFF_MS
    let lastDataRev: number | null = opts.sinceRev ?? null

    const stop = () => {
      if (closed) return
      closed = true
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      if (ws) {
        try { ws.close(1000) } catch { /* ignore */ }
        ws = null
      }
      const map = this.byThread.get(opts.threadId)
      if (map?.get(key)?.stop === stop) {
        map.delete(key)
        if (map.size === 0) this.byThread.delete(opts.threadId)
      }
      opts.onChange()
    }

    const onAbort = () => stop()
    opts.signal.addEventListener('abort', onAbort, { once: true })

    let map = this.byThread.get(opts.threadId)
    if (!map) {
      map = new Map()
      this.byThread.set(opts.threadId, map)
    }
    map.set(key, { entry, stop })
    opts.onChange()

    const subscribeParts: string[] = []
    if (opts.onData) subscribeParts.push('data')
    if (opts.onText) subscribeParts.push('text')
    const subscribe = (subscribeParts.length ? subscribeParts : ['data', 'text']).join(',')
    const createWs: WebSocketFactory = opts.wsFactory ?? ((url) => new WebSocket(url) as unknown as WebSocketLike)

    const scheduleReconnect = (errMsg?: string) => {
      if (closed || opts.signal.aborted) return
      entry.status = 'reconnecting'
      if (errMsg) entry.lastError = errMsg
      opts.onChange()
      const delay = backoff
      backoff = Math.min(backoff * 2, MAX_BACKOFF_MS)
      retryTimer = setTimeout(() => {
        retryTimer = null
        void connect()
      }, delay)
    }

    const connect = async () => {
      if (closed || opts.signal.aborted) return
      let capUrl: string
      try {
        const client = await opts.getClient()
        const cap = await client.mintCapability(opts.item, { role: 'read', ttl: '1d', signal: opts.signal })
        capUrl = cap.url
      } catch (e) {
        if (closed || opts.signal.aborted) return
        // The client refuses a server other than the watch's own (the configured one changed): final, never another's item.
        if ((e as { kind?: unknown }).kind === 'missing_server') {
          entry.status = 'error'
          entry.lastError = (e as Error).message
          opts.onEvent({ ...entry }, { kind: 'gone', item: opts.item, title: opts.title, reason: (e as Error).message, status: 'missing-server' })
          stop()
          return
        }
        if (e instanceof GunkApiError && (e.status === 404 || e.status === 410 || e.status === 403 || e.status === 401)) {
          entry.status = 'error'
          entry.lastError = e.message
          const status = e.status === 401 || e.status === 403 ? 'denied' : 'gone'
          opts.onEvent({ ...entry }, { kind: 'gone', item: opts.item, title: opts.title, reason: e.message, status })
          stop()
          return
        }
        scheduleReconnect(e instanceof Error ? e.message : String(e))
        return
      }
      if (closed || opts.signal.aborted) return

      const wsUrl = capUrl.replace(/^http/, 'ws') + `_ws?subscribe=${subscribe}`
      let socket: WebSocketLike
      try {
        socket = createWs(wsUrl)
      } catch (e) {
        scheduleReconnect(e instanceof Error ? e.message : String(e))
        return
      }
      ws = socket

      socket.onopen = () => {
        if (closed || ws !== socket) return
        backoff = INITIAL_BACKOFF_MS
        entry.status = 'connected'
        entry.lastError = undefined
        opts.onChange()
      }

      socket.onmessage = (ev) => {
        if (closed || ws !== socket) return
        const raw = typeof ev.data === 'string'
          ? ev.data
          : ev.data instanceof ArrayBuffer
            ? new TextDecoder().decode(ev.data)
            : ''
        if (!raw) return
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(raw) as Record<string, unknown>
        } catch {
          return
        }
        if (msg.type === 'hello') {
          // Every (re)connect starts with the current revision: past the last one seen, something was missed.
          const rev = typeof msg.dataRev === 'number' ? msg.dataRev : null
          if (rev !== null && lastDataRev !== null && rev > lastDataRev && opts.onData) {
            opts.onEvent({ ...entry }, { kind: 'resync', item: opts.item, title: opts.title, fromRev: lastDataRev, dataRev: rev })
          }
          if (rev !== null) lastDataRev = Math.max(lastDataRev ?? 0, rev)
          return
        }
        if (msg.type === 'op' && typeof msg.dataRev === 'number') lastDataRev = Math.max(lastDataRev ?? 0, msg.dataRev)
        if (msg.type === 'op' && opts.onData) {
          const opPath = typeof msg.path === 'string' ? msg.path : ''
          const opName = typeof msg.op === 'string' ? msg.op : 'op'
          if (!pointerMatches(opts.pointer, opPath, opName, msg.value)) return
          entry.lastEventAt = Date.now()
          opts.onChange()
          opts.onEvent({ ...entry }, {
            kind: 'data',
            item: opts.item,
            title: opts.title,
            op: opName,
            path: opPath || '/',
            dataRev: typeof msg.dataRev === 'number' ? msg.dataRev : 0,
            actor: typeof msg.actor === 'string' ? msg.actor : 'unknown',
            ...(msg.value !== undefined ? { value: msg.value } : {}),
          })
        } else if (msg.type === 'text_delta' && opts.onText) {
          entry.lastEventAt = Date.now()
          opts.onChange()
          opts.onEvent({ ...entry }, {
            kind: 'text',
            item: opts.item,
            title: opts.title,
            textRev: typeof msg.textRev === 'number' ? msg.textRev : 0,
            actor: typeof msg.actor === 'string' ? msg.actor : 'unknown',
          })
        }
      }

      socket.onerror = () => {
        // onclose will handle reconnect
      }

      socket.onclose = (ev) => {
        if (ws === socket) ws = null
        if (closed || opts.signal.aborted) return
        if (ev?.code === CLOSE_NOT_FOUND) {
          opts.onEvent({ ...entry }, {
            kind: 'gone',
            item: opts.item,
            title: opts.title,
            reason: ev.reason || 'item deleted or expired',
            status: 'gone',
          })
          stop()
          return
        }
        scheduleReconnect(ev?.reason || (ev?.code ? `closed (${ev.code})` : 'disconnected'))
      }
    }

    void connect()
    return { ...entry }
  }

  /** Stop one watch by its key (an item's ID, or a binding's), or all of a thread's. */
  stop(threadId: string, key?: string): boolean {
    const map = this.byThread.get(threadId)
    if (!map) return false
    if (key !== undefined) {
      const active = map.get(key)
      if (!active) return false
      active.stop()
      return true
    }
    const all = [...map.values()]
    for (const active of all) active.stop()
    return all.length > 0
  }

  stopAll(): void {
    for (const map of [...this.byThread.values()]) {
      for (const active of [...map.values()]) active.stop()
    }
  }
}
