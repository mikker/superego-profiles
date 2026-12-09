// WebSocket watcher for Gunk items: maintains one _ws connection per (thread, item), re-mints owner capabilities on
// close/fencing (4003), filters events by JSON pointer, and emits daemon-safe summaries without forwarding untrusted
// guest content directly.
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
  | { kind: 'gone'; item: string; title: string; reason: string }

export type StartWatchOpts = {
  threadId: string
  item: string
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

  list(threadId: string): WatchEntry[] {
    const map = this.byThread.get(threadId)
    if (!map) return []
    return [...map.values()].map((w) => ({ ...w.entry }))
  }

  has(threadId: string, item: string): boolean {
    return this.byThread.get(threadId)?.has(item) ?? false
  }

  start(opts: StartWatchOpts): WatchEntry {
    this.stop(opts.threadId, opts.item)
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
      if (map?.get(opts.item)?.stop === stop) {
        map.delete(opts.item)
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
    map.set(opts.item, { entry, stop })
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
        if (e instanceof GunkApiError && (e.status === 404 || e.status === 410 || e.status === 403 || e.status === 401)) {
          entry.status = 'error'
          entry.lastError = e.message
          opts.onEvent({ ...entry }, { kind: 'gone', item: opts.item, title: opts.title, reason: e.message })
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

      // Wait for open + catch up: after a 4003 reconnect (e.g. user changed sharing), check current state once.
      let sawFirstConnect = false
      socket.onopen = () => {
        if (closed || ws !== socket) return
        const isReconnect = sawFirstConnect
        sawFirstConnect = true
        backoff = INITIAL_BACKOFF_MS
        entry.status = 'connected'
        entry.lastError = undefined
        opts.onChange()
        if (isReconnect && opts.onData) {
          opts.onEvent({ ...entry }, {
            kind: 'data',
            item: opts.item,
            title: opts.title,
            op: 'reconnect',
            path: opts.pointer || '/',
            dataRev: 0,
            actor: 'system:reconnect',
          })
        }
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

  stop(threadId: string, item?: string): boolean {
    const map = this.byThread.get(threadId)
    if (!map) return false
    if (item !== undefined) {
      const active = map.get(item)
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
