// gunk, daemon half: settings (URL + secret token), thin HTTP client, agent tools for creating/pushing/editing/sharing/
// watching Gunk items, live _ws watch manager that wakes threads via notices, @gunk: mention resolver, thread-linked
// item facts, and methods/actions for the UI pane (browse, open with doc/data/history, share, restore, watch).
import { basename, isAbsolute, resolve } from 'node:path'
import {
  arr, bool, defineAction, defineDaemonExtension, defineExtension, defineTool, int, lit, obj, opt, RpcError, section, str, union, unknown,
} from 'superego'
import {
  collectLocalFiles, GunkClient, normalizePointer, readLocalFile, toRpcError, type FetchLike,
} from './client.ts'
import {
  about, DEFAULT_URL, KEY, MENTION, normalizeBaseUrl, PANE, shareUrlsOf, WATCHES_VALUE,
  type CanvasBoard, type CanvasSyncResult, type GuestCanvasMark, type GunkConfigInfo, type GunkItemMeta,
  type LinkAccess, type ThreadFacts, type ThreadItemRef, type WatchEntry,
} from './shared.ts'
import { CANVAS_BOARD_HTML } from './canvas-app.ts'
import { WatchManager, type WatchEvent, type WebSocketFactory } from './watch.ts'

export type GunkExtensionOptions = {
  fetch?: FetchLike
  wsFactory?: WebSocketFactory
}

const ACCESS = union([lit('none'), lit('read'), lit('write')])
const MAX_THREAD_ITEMS = 12
const WAKES_PER_ITEM_PER_HOUR = 20
const MAX_OWN_REVS = 200
const MAX_INLINE_CHARS = 4000
const QUICK_COOLDOWN_MS = 150

/** Extract a JSON object from a quick-model reply (tolerates markdown fences). */
export function extractJsonPatch(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidate = (fenced?.[1] ?? trimmed).trim()
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // ignore malformed JSON
  }
  return null
}

type JsonVal = string | number | boolean | null | JsonVal[] | { [k: string]: JsonVal }

const toRef = (item: GunkItemMeta): ThreadItemRef => ({
  id: item.id,
  slug: item.slug,
  title: item.title,
  linkAccess: item.linkAccess,
  hasIndexHtml: item.hasIndexHtml,
  updatedAt: item.updatedAt,
})

const textOut = (payload: unknown, details?: Record<string, JsonVal>) => ({
  output: [{ type: 'text' as const, text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }],
  ...(details ? { details } : {}),
})

export function gunkExtension(options: GunkExtensionOptions = {}) {
  const fetchImpl = options.fetch ?? fetch
  const wsFactory = options.wsFactory

  return defineDaemonExtension({
    ...about,
    setup(superego) {
      superego.settings.register({
        id: 'gunk',
        title: 'Gunk',
        description: 'Connect to your self-hosted Gunk server to publish HTML apps, collaborative Markdown docs, and live JSON stores.',
        settings: [
          {
            key: KEY.url,
            title: 'Server URL',
            description: 'Base URL of your Gunk server.',
            type: { type: 'string', placeholder: DEFAULT_URL },
            default: DEFAULT_URL,
          },
          {
            key: KEY.token,
            title: 'API token',
            description: 'Bearer token (gk_…) with rw or admin scope. Kept in Superego’s secret store.',
            type: { type: 'secret', placeholder: 'gk_…' },
          },
        ],
      })

      const configValue = superego.value<GunkConfigInfo>('gunk.config', {
        url: normalizeBaseUrl(superego.settings.get<string>(KEY.url)),
        configured: false,
      })

      async function publishConfig() {
        const url = normalizeBaseUrl(superego.settings.get<string>(KEY.url))
        const token = await superego.secrets.get(KEY.token)
        configValue.set({ url, configured: Boolean(token?.trim()) })
      }
      void publishConfig().catch(() => {})
      superego.settings.onChange(() => { void publishConfig().catch(() => {}) })
      superego.secrets.onChange(KEY.token, () => { void publishConfig().catch(() => {}) })

      type ThreadState = {
        items: ThreadItemRef[]
        canvasItem?: string
        syncedGuestMarks?: string[]
      }
      const threadState = superego.state<ThreadState>()
      const watchesValue = superego.scopedValue<WatchEntry[]>(WATCHES_VALUE, [])
      const watches = new WatchManager()
      /** Revisions written by this daemon itself (`${item}:d${rev}` / `${item}:t${rev}`), ignored by watch notices. */
      const ownRevs = new Set<string>()
      function noteOwnRev(item: string, kind: 'd' | 't', rev: number) {
        const key = `${item}:${kind}${rev}`
        ownRevs.add(key)
        if (ownRevs.size > MAX_OWN_REVS) {
          const first = ownRevs.values().next().value
          if (first) ownRevs.delete(first)
        }
      }

      function publishWatches(threadId: string) {
        if (superego.signal.aborted) return
        watchesValue.set(threadId, watches.list(threadId))
      }

      superego.facts(({ id, state }): ThreadFacts | undefined => {
        const st = state as ThreadState | ThreadItemRef[] | undefined
        const items = Array.isArray(st) ? st : (st?.items ?? [])
        const canvasItem = Array.isArray(st) ? undefined : st?.canvasItem
        const watching = watches.list(id).map((w) => w.item)
        if (!items.length && !watching.length && !canvasItem) return undefined
        return {
          items,
          ...(watching.length ? { watching } : {}),
          ...(canvasItem ? { canvasItem } : {}),
        }
      })

      async function recordItem(threadId: string | undefined, item: GunkItemMeta, opts?: { asCanvas?: boolean }) {
        if (!threadId) return
        const ref = toRef(item)
        await threadState.update(threadId, (prev) => {
          const prevItems = Array.isArray(prev) ? prev : (prev?.items ?? [])
          const prevCanvas = Array.isArray(prev) ? undefined : prev?.canvasItem
          const prevSynced = Array.isArray(prev) ? undefined : prev?.syncedGuestMarks
          const rest = prevItems.filter((x) => x.id !== ref.id)
          return {
            items: [ref, ...rest].slice(0, MAX_THREAD_ITEMS),
            ...(opts?.asCanvas ? { canvasItem: ref.id } : prevCanvas ? { canvasItem: prevCanvas } : {}),
            ...(prevSynced ? { syncedGuestMarks: prevSynced } : {}),
          }
        })
      }

      /** Pull new `/guestMarks` from a shared canvas Gunk item and import them into the thread's local Canvas via `canvas.mark`. */
      async function importCanvasGuestMarks(threadId: string, itemId: string): Promise<number> {
        const client = await clientFor(threadId)
        const { value } = await client.getData(itemId, '/guestMarks')
        if (!value || typeof value !== 'object' || Array.isArray(value)) return 0
        const prev = await threadState.get(threadId)
        const synced = new Set<string>(Array.isArray(prev) ? [] : (prev?.syncedGuestMarks ?? []))
        let imported = 0
        for (const raw of Object.values(value as Record<string, unknown>)) {
          if (!raw || typeof raw !== 'object') continue
          const m = raw as Partial<GuestCanvasMark>
          if (!m.id || !m.on || !m.shape || synced.has(m.id)) continue
          const authorPrefix = m.author ? `[${m.author}] ` : '[Gunk] '
          const text = `${authorPrefix}${m.text?.trim() || '(mark)'}`
          try {
            await superego.dispatch('canvas.mark', {
              thread: threadId,
              on: m.on,
              shape: m.shape,
              text,
            })
            synced.add(m.id)
            imported += 1
          } catch {
            // Frame may no longer exist or canvas extension off; skip cleanly.
          }
        }
        if (imported > 0) {
          await threadState.update(threadId, (cur) => {
            const items = Array.isArray(cur) ? cur : (cur?.items ?? [])
            const canvasItem = Array.isArray(cur) ? undefined : cur?.canvasItem
            return {
              items,
              ...(canvasItem ? { canvasItem } : {}),
              syncedGuestMarks: [...synced].slice(-500),
            }
          })
        }
        return imported
      }

      /** Export a thread's Canvas board + frame snapshots to a Gunk item and attach live sync/wake watches. */
      async function shareCanvasToGunk(params: {
        threadId: string
        board: CanvasBoard
        title?: string
        item?: string
        linkAccess?: LinkAccess
        ttl?: string
        openPane?: boolean
      }): Promise<CanvasSyncResult> {
        const client = await clientFor(params.threadId)
        const prev = await threadState.get(params.threadId)
        const existingId = params.item ?? (Array.isArray(prev) ? undefined : prev?.canvasItem)
        const threadInfo = await superego.threads.get(params.threadId).catch(() => undefined)
        const boardTitle = params.title ?? (threadInfo?.title ? `${threadInfo.title} — Canvas` : 'Canvas Review')

        let itemId: string
        let created = false
        if (existingId) {
          itemId = existingId
          if (params.title) await client.patchItem(itemId, { title: boardTitle })
        } else {
          const res = await client.createItem({
            title: boardTitle,
            tags: ['canvas', 'superego'],
            linkAccess: params.linkAccess ?? 'write',
            ...(params.ttl ? { ttl: params.ttl } : { ttl: '14d' }),
          })
          itemId = res.item.id
          created = true
        }

        // Upload the self-contained multiplayer Canvas board HTML app.
        const htmlBytes = new TextEncoder().encode(CANVAS_BOARD_HTML)
        await client.uploadFile(itemId, 'index.html', htmlBytes)

        // Upload each captured/generated frame snapshot via canvas.snapshot.
        let framesUploaded = 0
        const exportedRounds = []
        for (const round of params.board.rounds ?? []) {
          const exportedFrames = []
          for (const frame of round.frames ?? []) {
            let file: string | undefined
            if (frame.snapshot) {
              try {
                const snap = await superego.call('canvas.snapshot', { thread: params.threadId, frame: frame.id }) as { data: string; mimeType: string }
                const ext = snap.mimeType === 'image/jpeg' ? 'jpg' : snap.mimeType === 'image/webp' ? 'webp' : snap.mimeType === 'image/gif' ? 'gif' : 'png'
                file = `frames/${frame.id}.${ext}`
                const rawBytes = Uint8Array.from(Buffer.from(snap.data, 'base64'))
                await client.uploadFile(itemId, file, rawBytes)
                framesUploaded += 1
              } catch {
                // Frame snapshot missing or canvas extension unavailable; keep frame entry without image.
              }
            }
            exportedFrames.push({
              id: frame.id,
              letter: frame.letter,
              label: frame.label,
              ...(file ? { file } : {}),
              ...(frame.viewport ? { viewport: frame.viewport } : {}),
              ...(frame.pick ? { pick: frame.pick } : {}),
              ...(frame.error ? { error: frame.error } : {}),
            })
          }
          exportedRounds.push({
            id: round.id,
            n: round.n,
            kind: round.kind,
            ...(round.ask ? { ask: round.ask } : {}),
            ...(round.cards?.length ? { cards: round.cards } : {}),
            frames: exportedFrames,
          })
        }

        // Merge rounds & baseMarks into Gunk data (preserving existing guestMarks and votes on re-sync).
        await client.patchData(itemId, 'merge', '', {
          title: boardTitle,
          rounds: exportedRounds,
          baseMarks: params.board.marks ?? [],
        })

        if (!created && params.linkAccess) {
          await client.shareItem(itemId, { linkAccess: params.linkAccess })
        }

        const opened = await client.openItem(itemId, { includeContent: false })
        await recordItem(params.threadId, opened.item, { asCanvas: true })

        // Watch this canvas item: auto-import `/guestMarks` into local Canvas silently, and wake on `/submitted`.
        await startWatch({
          threadId: params.threadId,
          item: opened.item.id,
          pointer: null,
          wake: true,
          onData: true,
          onText: false,
          canvasSync: true,
        })

        if (params.openPane) {
          await superego.dispatch('pane.open', {
            thread: params.threadId,
            kind: PANE,
            params: { item: opened.item.id, title: opened.item.title },
            title: opened.item.title,
          }).catch(() => {})
        }

        return {
          item: opened.item,
          ownerUrl: opened.ownerUrl,
          viewUrl: opened.viewUrl,
          editUrl: opened.editUrl,
          dashboardUrl: opened.dashboardUrl,
          framesUploaded,
          created,
        }
      }

      async function clientFor(threadId?: string): Promise<GunkClient> {
        const url = normalizeBaseUrl(superego.settings.get<string>(KEY.url))
        const token = (await superego.secrets.get(KEY.token))?.trim()
        if (!token) {
          throw new RpcError(
            'not_configured',
            'Gunk API token is not set. Add your token in Settings → Gunk.',
          )
        }
        return new GunkClient(url, token, fetchImpl, threadId)
      }

      /** Serialize quick-model responses per item so rapid clicks don't race. */
      const quickBusy = new Set<string>()

      async function runQuickResponder(threadId: string, entry: WatchEntry, event: Extract<WatchEvent, { kind: 'data' }>) {
        if (!entry.quickPrompt || superego.signal.aborted) return
        if (quickBusy.has(event.item)) return
        quickBusy.add(event.item)
        try {
          const client = await clientFor(threadId)
          const { value: currentData } = await client.getData(event.item, '')
          const system = [
            entry.quickPrompt,
            '',
            'Respond ONLY with a single JSON object to RFC 7396 merge-patch at the item root (""), or {} if no update is needed.',
            'Do not include prose outside the JSON object.',
          ].join('\n')
          const prompt = [
            `Item: ${event.title} (${event.item})`,
            `Triggered by: ${event.op} at ${event.path} (dataRev ${event.dataRev}) by ${event.actor}`,
            `Current JSON data:`,
            JSON.stringify(currentData ?? {}),
          ].join('\n')
          const reply = await superego.complete({
            thread: threadId,
            tier: 'quick',
            system,
            prompt,
            maxTokens: 512,
            signal: superego.signal,
          })
          const patch = extractJsonPatch(reply.text)
          if (patch && Object.keys(patch).length > 0) {
            const res = await client.patchData(event.item, 'merge', '', patch)
            noteOwnRev(event.item, 'd', res.dataRev)
          }
        } catch (e) {
          // Fall back cleanly to a quiet notice if quick model fails or is unavailable.
          void superego.threads.notice(threadId, {
            text: `Quick responder failed on **${event.title}**: ${e instanceof Error ? e.message : String(e)}`,
            agent: false,
            quiet: true,
          }).catch(() => {})
        } finally {
          setTimeout(() => quickBusy.delete(event.item), QUICK_COOLDOWN_MS)
        }
      }

      function emitWatchNotice(threadId: string, entry: WatchEntry, event: WatchEvent, canvasSync = false) {
        if (superego.signal.aborted) return
        if (event.kind === 'gone') {
          void superego.threads.notice(threadId, {
            text: `Stopped watching Gunk item **${event.title}** (\`${event.item}\`): ${event.reason}.`,
            agent: `Watch on Gunk item ${event.item} stopped: ${event.reason}.`,
          }).catch(() => {})
          return
        }
        // Ignore our own agent/daemon writes so we never self-notify or burn wake budget.
        const revKey = event.kind === 'data' ? `${event.item}:d${event.dataRev}` : `${event.item}:t${event.textRev}`
        if (ownRevs.has(revKey)) return
        // For shared Canvas items: silently sync new `/guestMarks` straight into the local Canvas,
        // and only wake the agent when someone clicks "Send feedback" (`/submitted`).
        if (canvasSync && event.kind === 'data') {
          if (event.path.startsWith('/guestMarks')) {
            void importCanvasGuestMarks(threadId, event.item).catch(() => {})
            return
          }
          if (!event.path.startsWith('/submitted')) {
            return
          }
          void importCanvasGuestMarks(threadId, event.item).catch(() => {})
        }
        // Speedup #2: quick-model side-responder (sub-second, zero main-thread context, no wake budget used).
        if (entry.quickPrompt && event.kind === 'data') {
          void runQuickResponder(threadId, entry, event)
          return
        }
        if (event.kind === 'data' && event.op === 'reconnect') return
        // Prompt-injection safety: never inline untrusted guest-written content in a waking notice.
        // Speedup #1: for trusted non-guest actors when `inline` is enabled, include the small changed JSON value
        // directly so the agent can respond on turn 1 without a `gunk_get` round-trip.
        const isGuest = event.actor.startsWith('guest:')
        let inlineSnippet = ''
        if (entry.inline && !isGuest && event.kind === 'data' && event.value !== undefined) {
          const serialized = JSON.stringify(event.value)
          if (serialized && serialized.length <= MAX_INLINE_CHARS) {
            inlineSnippet = `\nValue:\n${serialized}`
          }
        }
        const summary = event.kind === 'data'
          ? `**${event.title}** · \`${event.path}\` (${event.op}, rev ${event.dataRev})`
          : `**${event.title}** · body updated (rev ${event.textRev})`
        const agentText = event.kind === 'data'
          ? inlineSnippet
            ? `Gunk item ${event.item} changed at ${event.path} (${event.op}, dataRev ${event.dataRev}) by ${event.actor}.${inlineSnippet}`
            : `Gunk item ${event.item} changed at ${event.path} (${event.op}, dataRev ${event.dataRev}) by ${event.actor}. Call gunk_get to inspect the new value.`
          : `Gunk item ${event.item} Markdown body changed (textRev ${event.textRev}) by ${event.actor}. Call gunk_get to inspect the updated body.`

        void superego.threads.notice(threadId, {
          text: summary,
          agent: agentText,
          quiet: true,
          ...(entry.wake ? { wake: { source: `gunk:${event.item}`, most: WAKES_PER_ITEM_PER_HOUR } } : {}),
        }).catch(() => {})
      }

      async function startWatch(params: {
        threadId: string
        item: string
        pointer?: string | null
        wake?: boolean
        onData?: boolean
        onText?: boolean
        inline?: boolean
        quickPrompt?: string | null
        canvasSync?: boolean
      }): Promise<WatchEntry> {
        const client = await clientFor(params.threadId)
        const snap = await client.getItem(params.item, { body: false, data: false })
        await recordItem(params.threadId, snap.item)
        const normalizedPtr = params.pointer ? normalizePointer(params.pointer) || null : null
        return watches.start({
          threadId: params.threadId,
          item: snap.item.id,
          title: snap.item.title,
          pointer: normalizedPtr,
          wake: params.wake ?? true,
          onData: params.onData ?? true,
          onText: params.onText ?? (normalizedPtr === null),
          inline: params.inline ?? false,
          quickPrompt: params.quickPrompt ?? null,
          getClient: () => clientFor(params.threadId),
          onEvent: (entry, ev) => emitWatchNotice(params.threadId, entry, ev, Boolean(params.canvasSync)),
          onChange: () => publishWatches(params.threadId),
          signal: superego.signal,
          wsFactory,
        })
      }

      // Clean up watches when a thread is archived.
      superego.thread({
        archived(thread) {
          watches.stop(thread.id)
          watchesValue.delete(thread.id)
        },
      })

      // ── Methods (reads for UI) ─────────────────────────────────────────────────────────────────────────────────────

      superego.method('gunk.list', async ({ q, tag, limit }) => {
        try {
          const client = await clientFor()
          return await client.listItems({ q, tag, limit: limit ?? 50 })
        } catch (e) {
          throw toRpcError(e)
        }
      }, {
        params: obj({
          q: opt(str()),
          tag: opt(str()),
          limit: opt(int({ minimum: 1, maximum: 200 })),
        }),
      })

      superego.method('gunk.open', async ({ item, role, thread, includeContent }) => {
        try {
          const client = await clientFor(thread)
          const res = await client.openItem(item, { role, includeContent: includeContent ?? true })
          await recordItem(thread, res.item)
          return res
        } catch (e) {
          throw toRpcError(e)
        }
      }, {
        params: obj({
          item: str({ minLength: 1 }),
          role: opt(union([lit('read'), lit('write')])),
          thread: opt(str()),
          includeContent: opt(bool()),
        }),
      })

      superego.method('gunk.history', async ({ item, thread }) => {
        try {
          const client = await clientFor(thread)
          return await client.getHistory(item)
        } catch (e) {
          throw toRpcError(e)
        }
      }, {
        params: obj({
          item: str({ minLength: 1 }),
          thread: opt(str()),
        }),
      })

      // ── Actions (mutations from UI / CLI) ──────────────────────────────────────────────────────────────────────────

      superego.action(defineAction({
        id: 'gunk.share',
        title: 'Change Gunk item sharing',
        expose: ['ui', 'cli'],
        params: obj({
          item: str({ minLength: 1 }),
          linkAccess: opt(ACCESS),
          rotate: opt(union([lit('view'), lit('edit'), lit('both')])),
          thread: opt(str()),
        }),
        async run({ item, linkAccess, rotate, thread }) {
          try {
            const client = await clientFor(thread)
            const res = await client.shareItem(item, {
              ...(linkAccess ? { linkAccess } : {}),
              ...(rotate ? { rotate } : {}),
            })
            await recordItem(thread, res.item)
            return {
              item: res.item,
              ...shareUrlsOf(client.baseUrl, res.item),
            }
          } catch (e) {
            throw toRpcError(e)
          }
        },
      }))

      superego.action(defineAction({
        id: 'gunk.restore',
        title: 'Restore Gunk item snapshot',
        expose: ['ui', 'cli'],
        params: obj({
          item: str({ minLength: 1 }),
          historyId: int({ minimum: 1 }),
          thread: opt(str()),
        }),
        async run({ item, historyId, thread }) {
          try {
            const client = await clientFor(thread)
            return await client.restoreHistory(item, historyId)
          } catch (e) {
            throw toRpcError(e)
          }
        },
      }))

      superego.action(defineAction({
        id: 'gunk.watch',
        title: 'Watch a Gunk item in this thread',
        expose: ['ui', 'cli'],
        thread: true,
        params: obj({
          thread: str({ minLength: 1 }),
          item: str({ minLength: 1 }),
          pointer: opt(str()),
          wake: opt(bool()),
          onData: opt(bool()),
          onText: opt(bool()),
        }),
        async run({ thread, item, pointer, wake, onData, onText }) {
          try {
            return await startWatch({ threadId: thread, item, pointer, wake, onData, onText })
          } catch (e) {
            throw toRpcError(e)
          }
        },
      }))

      superego.action(defineAction({
        id: 'gunk.unwatch',
        title: 'Stop watching a Gunk item',
        expose: ['ui', 'cli'],
        thread: true,
        params: obj({
          thread: str({ minLength: 1 }),
          item: opt(str()),
        }),
        async run({ thread, item }) {
          const stopped = watches.stop(thread, item || undefined)
          publishWatches(thread)
          return { stopped }
        },
      }))

      superego.action(defineAction({
        id: 'gunk.shareCanvas',
        title: 'Share Canvas to Gunk',
        description: 'Export this thread’s Canvas (rounds, frames, marks) to a live multiplayer Gunk review board and sync guest marks back.',
        expose: ['ui', 'cli'],
        thread: true,
        params: obj({
          thread: str({ minLength: 1 }),
          board: unknown({ description: 'CanvasBoard object from canvas.board' }),
          title: opt(str()),
          item: opt(str()),
          linkAccess: opt(ACCESS),
          ttl: opt(str()),
          openPane: opt(bool()),
        }),
        async run({ thread, board, title, item, linkAccess, ttl, openPane }) {
          try {
            return await shareCanvasToGunk({
              threadId: thread,
              board: (board as CanvasBoard | undefined) ?? {},
              title,
              item,
              linkAccess,
              ttl,
              openPane,
            })
          } catch (e) {
            throw toRpcError(e)
          }
        },
      }))

      superego.action(defineAction({
        id: 'gunk.syncCanvasMarks',
        title: 'Import guest marks from shared Gunk Canvas',
        expose: ['ui', 'cli'],
        thread: true,
        params: obj({
          thread: str({ minLength: 1 }),
          item: opt(str()),
        }),
        async run({ thread, item }) {
          try {
            const st = await threadState.get(thread)
            const id = item ?? (Array.isArray(st) ? undefined : st?.canvasItem)
            if (!id) throw new RpcError('not_found', 'No shared Gunk Canvas for this thread.')
            const imported = await importCanvasGuestMarks(thread, id)
            return { item: id, imported }
          } catch (e) {
            throw toRpcError(e)
          }
        },
      }))

      superego.action(defineAction({
        id: 'gunk.browse',
        title: 'Browse Gunk items',
        description: 'Open the Gunk item browser beside this thread.',
        expose: ['ui', 'cli'],
        thread: true,
        params: obj({
          thread: str({ minLength: 1 }),
          item: opt(str()),
        }),
        async run({ thread, item }) {
          return superego.dispatch('pane.open', {
            thread,
            kind: PANE,
            ...(item ? { params: { item }, title: item } : { title: 'Gunk' }),
          })
        },
      }))

      // ── Mentions (@gunk:<id-or-slug>) ──────────────────────────────────────────────────────────────────────────────

      superego.mention(MENTION, async ({ id, thread }) => {
        try {
          const client = await clientFor(thread.id)
          const snap = await client.getItem(id, { body: false, data: false })
          await recordItem(thread.id, snap.item)
          const urls = shareUrlsOf(client.baseUrl, snap.item)
          const kind = snap.item.hasIndexHtml ? 'HTML app' : 'doc/store'
          return `${JSON.stringify(snap.item.title)} (${kind}, id: ${snap.item.id}${snap.item.slug ? `, slug: ${snap.item.slug}` : ''}, sharing: ${snap.item.linkAccess}, dashboard: ${urls.dashboardUrl}). Read with gunk_get.`
        } catch {
          return undefined
        }
      }, { noun: 'Gunk item' })

      // ── Agent tools ────────────────────────────────────────────────────────────────────────────────────────────────

      const gunkCreate = defineTool({
        name: 'gunk_create',
        description: 'Create a new Gunk item (collaborative Markdown body, live JSON data, optional share access and TTL). Returns item metadata and share/owner URLs.',
        parameters: obj({
          title: str({ minLength: 1, description: 'Item title' }),
          slug: opt(str({ description: 'Optional unique human-readable slug' })),
          tags: opt(arr(str(), { description: 'Optional tags' })),
          body: opt(str({ description: 'Initial Markdown body' })),
          data: opt(unknown({ description: 'Initial JSON data document' })),
          linkAccess: opt(ACCESS),
          ttl: opt(str({ description: 'Expiry duration such as "7d", "2h", "30m" (max 365d)' })),
          pinned: opt(bool({ description: 'Pin item so it never expires' })),
          openPane: opt(bool({ description: 'Open the item in a Gunk pane beside this thread (default false)' })),
        }),
        async execute(args, api, ctx) {
          const threadId = superego.threads.of(api.conversationId)
          const client = await clientFor(threadId)
          const created = await client.createItem({
            title: args.title,
            ...(args.slug ? { slug: args.slug } : {}),
            ...(args.tags ? { tags: args.tags } : {}),
            ...(args.body !== undefined ? { body: args.body } : {}),
            ...(args.data !== undefined ? { data: args.data } : {}),
            ...(args.linkAccess ? { linkAccess: args.linkAccess } : {}),
            ...(args.ttl ? { ttl: args.ttl } : {}),
            ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
          }, ctx.abortSignal)
          await recordItem(threadId, created.item)
          const opened = await client.openItem(created.item.id, { includeContent: false, signal: ctx.abortSignal })
          if (args.openPane && threadId) {
            await superego.dispatch('pane.open', {
              thread: threadId,
              kind: PANE,
              params: { item: created.item.id, title: created.item.title },
              title: created.item.title,
            }).catch(() => {})
          }
          return textOut(opened, {
            id: created.item.id,
            title: created.item.title,
            linkAccess: created.item.linkAccess,
            viewUrl: opened.viewUrl,
            editUrl: opened.editUrl,
          })
        },
      })

      const gunkPush = defineTool({
        name: 'gunk_push',
        description: 'Upload a local file or folder (such as an HTML mini-app with index.html) to a Gunk item. Creates a new item if `item` is omitted. Use relative paths inside HTML apps; only `/_sdk.js` is root-relative.',
        parameters: obj({
          path: str({ minLength: 1, description: 'Local file or folder path (relative to the thread cwd, or absolute)' }),
          item: opt(str({ description: 'Existing item ID or slug to update; omit to create a new item' })),
          title: opt(str({ description: 'Title for a new item (defaults to folder/file name) or updated title' })),
          slug: opt(str({ description: 'Optional slug' })),
          tags: opt(arr(str())),
          linkAccess: opt(ACCESS),
          ttl: opt(str({ description: 'Expiry duration such as "7d" or "48h"' })),
          pinned: opt(bool()),
          sync: opt(bool({ description: 'When pushing a folder to an existing item, delete remote files missing locally' })),
          openPane: opt(bool({ description: 'Open the pushed item in a Gunk pane beside this thread (default true)' })),
        }),
        async execute(args, api, ctx) {
          const threadId = superego.threads.of(api.conversationId)
          const cwd = api.env?.cwd ?? (threadId ? (await superego.threads.get(threadId)).cwd : process.cwd())
          const target = isAbsolute(args.path) ? args.path : resolve(cwd, args.path)
          const { files, isDir, warnings } = await collectLocalFiles(target)
          if (files.length === 0) throw new Error(`Nothing to push in ${args.path}`)
          if (args.sync && !isDir) throw new Error('sync requires a folder path')

          const client = await clientFor(threadId)
          let id: string
          let created = false
          if (args.item) {
            id = args.item
            const patch: Record<string, unknown> = {}
            if (args.title) patch.title = args.title
            if (args.slug) patch.slug = args.slug
            if (args.tags) patch.tags = args.tags
            if (args.ttl) patch.ttl = args.ttl
            if (args.pinned !== undefined) patch.pinned = args.pinned
            if (Object.keys(patch).length) await client.patchItem(id, patch, ctx.abortSignal)
          } else {
            const res = await client.createItem({
              title: args.title ?? basename(target),
              linkAccess: args.linkAccess ?? 'none',
              ...(args.slug ? { slug: args.slug } : {}),
              ...(args.tags ? { tags: args.tags } : {}),
              ...(args.ttl ? { ttl: args.ttl } : {}),
              ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
            }, ctx.abortSignal)
            id = res.item.id
            created = true
          }

          let totalBytes = 0
          for (const f of files) {
            const bytes = await readLocalFile(f.abs)
            await client.uploadFile(id, f.path, bytes, ctx.abortSignal)
            totalBytes += bytes.byteLength
          }

          const deleted: string[] = []
          if (args.sync) {
            const snap = await client.getItem(id, { signal: ctx.abortSignal })
            const keep = new Set(files.map((f) => f.path))
            for (const remote of snap.files) {
              if (!keep.has(remote.path)) {
                await client.deleteFile(id, remote.path, ctx.abortSignal)
                deleted.push(remote.path)
              }
            }
          }

          if (args.item && args.linkAccess) {
            await client.shareItem(id, { linkAccess: args.linkAccess }, ctx.abortSignal)
          }

          const opened = await client.openItem(id, { includeContent: false, signal: ctx.abortSignal })
          await recordItem(threadId, opened.item)

          if ((args.openPane ?? true) && threadId) {
            await superego.dispatch('pane.open', {
              thread: threadId,
              kind: PANE,
              params: { item: opened.item.id, title: opened.item.title },
              title: opened.item.title,
            }).catch(() => {})
          }

          return textOut(
            {
              ...opened,
              created,
              uploadedCount: files.length,
              totalBytes,
              deleted,
              warnings,
            },
            {
              id: opened.item.id,
              title: opened.item.title,
              files: files.length,
              bytes: totalBytes,
              linkAccess: opened.item.linkAccess,
            },
          )
        },
      })

      const gunkGet = defineTool({
        name: 'gunk_get',
        description: 'Read a Gunk item’s metadata, file manifest, and optionally its Markdown body, JSON data (whole or at a JSON pointer), and share URLs.',
        parameters: obj({
          item: str({ minLength: 1, description: 'Item ID or slug' }),
          pointer: opt(str({ description: 'JSON pointer to read only that subtree (e.g. "/decisions" or "/todos/t1")' })),
          includeBody: opt(bool({ description: 'Include Markdown body (default true when pointer is omitted)' })),
          includeData: opt(bool({ description: 'Include full JSON data (default true when pointer is omitted)' })),
        }),
        replay: 'safe',
        async execute(args, api, ctx) {
          const threadId = superego.threads.of(api.conversationId)
          const client = await clientFor(threadId)
          if (args.pointer !== undefined) {
            const ptr = normalizePointer(args.pointer)
            const [snap, sub] = await Promise.all([
              client.getItem(args.item, { body: false, data: false, signal: ctx.abortSignal }),
              client.getData(args.item, ptr, ctx.abortSignal),
            ])
            await recordItem(threadId, snap.item)
            return textOut(
              {
                item: snap.item,
                pointer: ptr || '/',
                dataRev: sub.dataRev ?? snap.item.dataRev,
                value: sub.value,
                ...shareUrlsOf(client.baseUrl, snap.item),
              },
              { id: snap.item.id, title: snap.item.title, pointer: ptr || '/' },
            )
          }
          const snap = await client.getItem(args.item, {
            body: args.includeBody ?? true,
            data: args.includeData ?? true,
            signal: ctx.abortSignal,
          })
          await recordItem(threadId, snap.item)
          return textOut(
            { ...snap, ...shareUrlsOf(client.baseUrl, snap.item) },
            { id: snap.item.id, title: snap.item.title, files: snap.files.length },
          )
        },
      })

      const gunkTextReplace = defineTool({
        name: 'gunk_text_replace',
        description: 'Replace one exact, unique occurrence of text in a Gunk item’s collaborative Markdown body. Merges cleanly with concurrent human edits.',
        parameters: obj({
          item: str({ minLength: 1, description: 'Item ID or slug' }),
          oldText: str({ minLength: 1, description: 'Exact existing text to replace (must occur exactly once)' }),
          newText: str({ description: 'Replacement text' }),
        }),
        async execute(args, api, ctx) {
          const threadId = superego.threads.of(api.conversationId)
          const client = await clientFor(threadId)
          const res = await client.replaceText(args.item, args.oldText, args.newText, ctx.abortSignal)
          noteOwnRev(args.item, 't', res.textRev)
          return textOut({ item: args.item, textRev: res.textRev }, { id: args.item, textRev: res.textRev })
        },
      })

      const gunkDataPatch = defineTool({
        name: 'gunk_data_patch',
        description: 'Mutate a Gunk item’s live JSON data at a JSON pointer: merge (RFC 7396, preferred), set, append (to array), or del. Connected browsers update live.',
        parameters: obj({
          item: str({ minLength: 1, description: 'Item ID or slug' }),
          op: union([lit('merge'), lit('set'), lit('append'), lit('del')], { description: 'Operation to perform' }),
          pointer: opt(str({ description: 'JSON pointer such as "/todos/t1" (empty or "/" for root)' })),
          value: opt(unknown({ description: 'JSON value for merge, set, or append' })),
          ifRev: opt(int({ description: 'Optional expected dataRev (required by server when `set` replaces an object or root)' })),
        }),
        async execute(args, api, ctx) {
          const threadId = superego.threads.of(api.conversationId)
          const client = await clientFor(threadId)
          const ptr = normalizePointer(args.pointer)
          const res = await client.patchData(args.item, args.op, ptr, args.value, args.ifRev, ctx.abortSignal)
          noteOwnRev(args.item, 'd', res.dataRev)
          return textOut(
            { item: args.item, op: args.op, pointer: ptr || '/', ...res },
            { id: args.item, op: args.op, pointer: ptr || '/', dataRev: res.dataRev },
          )
        },
      })

      const gunkShare = defineTool({
        name: 'gunk_share',
        description: 'Set sharing access on a Gunk item (`none`, `read`, `write`) and optionally rotate its tokens. Revoking closes live guest sockets immediately.',
        parameters: obj({
          item: str({ minLength: 1, description: 'Item ID or slug' }),
          linkAccess: opt(ACCESS),
          rotate: opt(union([lit('view'), lit('edit'), lit('both')])),
        }),
        async execute(args, api, ctx) {
          const threadId = superego.threads.of(api.conversationId)
          const client = await clientFor(threadId)
          const res = await client.shareItem(args.item, {
            ...(args.linkAccess ? { linkAccess: args.linkAccess } : {}),
            ...(args.rotate ? { rotate: args.rotate } : {}),
          }, ctx.abortSignal)
          await recordItem(threadId, res.item)
          const urls = shareUrlsOf(client.baseUrl, res.item)
          return textOut(
            { item: res.item, ...urls },
            { id: res.item.id, title: res.item.title, linkAccess: res.item.linkAccess },
          )
        },
      })

      const gunkWatch = defineTool({
        name: 'gunk_watch',
        description: 'Watch a Gunk item over its live WebSocket in the background and notify (and optionally wake) this thread when data or text changes. Use `pointer` to only react to a specific JSON subtree (e.g. "/submitted"). Set `inline: true` for trusted owner-only items to include small JSON payloads directly in the notice (1 turn instead of 2). Set `quickPrompt` to handle events directly via a fast stateless Quick-model side-call that returns a root JSON merge-patch without waking the main thread.',
        parameters: obj({
          item: str({ minLength: 1, description: 'Item ID or slug' }),
          pointer: opt(str({ description: 'Optional JSON pointer filter (e.g. "/decisions" or "/submitted")' })),
          wake: opt(bool({ description: 'Wake this thread’s agent automatically on matching changes (default true)' })),
          onData: opt(bool({ description: 'Watch JSON data ops (default true)' })),
          onText: opt(bool({ description: 'Watch Markdown body edits (default true when pointer is omitted)' })),
          inline: opt(bool({ description: 'Include small JSON op values directly in the notice for trusted (non-guest) actors to save a gunk_get round-trip (default false)' })),
          quickPrompt: opt(str({ description: 'Optional system prompt for a fast stateless Quick-model responder: receives full item JSON on each matching op and applies its returned JSON merge-patch directly without waking this thread' })),
        }),
        async execute(args, api) {
          const threadId = superego.threads.of(api.conversationId)
          if (!threadId) throw new Error('No thread for this tool call')
          const entry = await startWatch({
            threadId,
            item: args.item,
            pointer: args.pointer,
            wake: args.wake ?? true,
            onData: args.onData ?? true,
            onText: args.onText ?? (args.pointer === undefined),
            inline: args.inline ?? false,
            quickPrompt: args.quickPrompt ?? null,
          })
          return textOut(entry, {
            id: entry.item,
            title: entry.title,
            pointer: entry.pointer ?? '/',
            wake: entry.wake,
            ...(entry.inline ? { inline: true } : {}),
            ...(entry.quickPrompt ? { quick: true } : {}),
          })
        },
      })

      const gunkUnwatch = defineTool({
        name: 'gunk_unwatch',
        description: 'Stop watching a Gunk item (or all watched items in this thread if `item` is omitted).',
        parameters: obj({
          item: opt(str({ description: 'Item ID to stop watching; omit to stop all watches for this thread' })),
        }),
        async execute(args, api) {
          const threadId = superego.threads.of(api.conversationId)
          if (!threadId) throw new Error('No thread for this tool call')
          const stopped = watches.stop(threadId, args.item || undefined)
          publishWatches(threadId)
          return textOut({ stopped, item: args.item ?? 'all' }, { stopped, item: args.item ?? 'all' })
        },
      })

      const gunkOpenPane = defineTool({
        name: 'gunk_open_pane',
        description: 'Open a Gunk item in the Gunk pane beside this thread so the user can view or interact with it live.',
        parameters: obj({
          item: str({ minLength: 1, description: 'Item ID or slug' }),
          title: opt(str({ description: 'Optional tab title' })),
          tab: opt(union([lit('app'), lit('doc'), lit('data'), lit('history')], { description: 'Initial tab to show' })),
        }),
        async execute(args, api, ctx) {
          const threadId = superego.threads.of(api.conversationId)
          if (!threadId) throw new Error('No thread for this tool call')
          let title = args.title
          try {
            const client = await clientFor(threadId)
            const snap = await client.getItem(args.item, { body: false, data: false, signal: ctx.abortSignal })
            await recordItem(threadId, snap.item)
            if (!title) title = snap.item.title
          } catch {
            // Pane itself will report any auth/not-found error cleanly.
          }
          await superego.dispatch('pane.open', {
            thread: threadId,
            kind: PANE,
            params: { item: args.item, ...(title ? { title } : {}), ...(args.tab ? { tab: args.tab } : {}) },
            ...(title ? { title } : {}),
          })
          return textOut({ opened: args.item, title: title ?? args.item }, { id: args.item, title: title ?? args.item })
        },
      })

      superego.agent(defineExtension({
        name: 'gunk',
        tools: [
          gunkCreate,
          gunkPush,
          gunkGet,
          gunkTextReplace,
          gunkDataPatch,
          gunkShare,
          gunkWatch,
          gunkUnwatch,
          gunkOpenPane,
        ],
        sections: [
          section('gunk', () => [
            'Gunk stores items that each combine a collaborative Markdown body, a live multiplayer JSON store (`data`), and hosted files (an `index.html` makes an item a live app).',
            '- Use `gunk_push` to publish a local HTML app or file and open it beside the thread; HTML apps use relative paths (`./app.js`) and `<script src="/_sdk.js"></script>` with `gunk.data` for persistence.',
            '- Use `gunk_watch` (optionally scoped to a JSON `pointer` like `"/submitted"`) to wake this thread when the user or a colleague interacts with an item; call `gunk_unwatch` when done.',
            '- Prefer `gunk_text_replace` over whole-body replacement and `gunk_data_patch` with `merge` over `set` on objects.',
            '- Items are private (`linkAccess: "none"`) by default; only call `gunk_share` with `read` or `write` when sharing with others.',
          ].join('\n')),
        ],
      }))

      return () => {
        watches.stopAll()
      }
    },
  })
}

export default gunkExtension()
