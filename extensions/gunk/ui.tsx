// gunk, UI half: the `gunk` pane (an item browser when opened without one: this thread's references, the project's pin,
// the server's items; an item's App/Doc/Data/History tabs, share, watch, pin and binding controls when showing one, or
// why it can't be shown), @gunk: composer mentions by reference, link handlers, header chip, pane suggestion, tool rows.
import { useEffect, useRef, useState } from 'react'
import {
  ArrowClockwiseIcon, ArrowCounterClockwiseIcon, ArrowLeftIcon, ArrowSquareOutIcon, BellIcon, call, ChatTextIcon, CheckIcon, CopyIcon,
  defineUiExtension, factsOf, FileTextIcon, GlobeIcon, has, HeaderChip, insertInComposer, List, ListItem, MagnifyingGlassIcon, Markdown,
  mentionRef, PaneAction, PaneHeader, PaneMessage, PaneNote, PaneTabs, PaneToolbar, PushPinIcon, ShapesIcon, SparkleIcon, TextField,
  ThreadMenuItem, useDispatch, useMethod, usePaneMention, useValue, WarningIcon, XIcon,
  type MachineEntry, type PaneProps, type PaneSuggestion, type ThreadInfo,
} from 'superego/ui'
import {
  about, ALIAS_RE, DEFAULT_URL, EMPTY_STATE, MENTION, PANE, parseGunkUrl, REFS_VALUE, WATCHES_VALUE,
  type CanvasBoard, type CanvasSyncResult, type GunkConfigInfo, type GunkHistoryEntry, type GunkIndexRow,
  type GunkOpenView, type GunkThreadState, type LinkAccess, type MentionRow, type PinView, type RefView, type ThreadFacts, type WatchEntry,
} from './shared.ts'

type PaneTab = 'app' | 'doc' | 'data' | 'history'

const ACCESS_OPTIONS: { value: LinkAccess; label: string }[] = [
  { value: 'none', label: 'Private' },
  { value: 'read', label: 'Read' },
  { value: 'write', label: 'Write' },
]

const TAB_OPTIONS: { value: PaneTab; label: string }[] = [
  { value: 'app', label: 'App' },
  { value: 'doc', label: 'Doc' },
  { value: 'data', label: 'Data' },
  { value: 'history', label: 'History' },
]

const usable = (machine: MachineEntry) => machine.state === 'connected' && has(machine, 'ext:gunk')

function copyText(text: string): Promise<boolean> {
  // Prefer synchronous execCommand('copy') fallback first (works inside Electron/HTTP where navigator.clipboard rejects),
  // then fall back to navigator.clipboard.writeText.
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      ta.style.pointerEvents = 'none'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      ta.remove()
      if (ok) return Promise.resolve(true)
    }
  } catch {
    // fall through to navigator.clipboard
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true, () => false)
  }
  return Promise.resolve(false)
}

function relTime(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return iso
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.round(s / 60)}m`
  if (s < 86400) return `${Math.round(s / 3600)}h`
  return `${Math.round(s / 86400)}d`
}

// ── Browser view (no item selected) ──────────────────────────────────────────────────────────────────────────────────

function GunkBrowser({
  machine,
  thread,
  onPick,
}: {
  machine: MachineEntry
  thread: ThreadInfo
  onPick: (ref: string, app: boolean) => void
}) {
  const dispatch = useDispatch()
  const [query, setQuery] = useState('')
  const [nonce, setNonce] = useState(0)
  const st = useValue<GunkThreadState>(machine, REFS_VALUE, { scope: thread.id }) ?? EMPTY_STATE
  const pin = useMethod<PinView>(machine.id, 'gunk.pin', { thread: thread.id }, { enabled: usable(machine), refresh: nonce })
  const { data, error, loading } = useMethod<{ items: GunkIndexRow[]; cursor: string | null }>(
    machine.id,
    'gunk.list',
    { q: query.trim() || undefined, limit: 80 },
    { enabled: usable(machine), refresh: `${nonce}:${query}` },
  )
  const q = query.trim().toLowerCase()
  const refs = st.refs.filter((r) => !q || r.title.toLowerCase().includes(q))
  const pinned = pin.data?.pin

  return (
    <div className="gunk-pane">
      <PaneHeader>
        <PaneNote>{data ? `${data.items.length} items` : 'Gunk'}</PaneNote>
        <PaneAction label="Refresh" icon={ArrowClockwiseIcon} priority={40} shrink={10} onClick={() => setNonce((n) => n + 1)} />
      </PaneHeader>
      <div className="gunk-browser__bar">
        <MagnifyingGlassIcon size={14} />
        <TextField aria-label="Search Gunk items" placeholder="Search items…" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="gunk-pane__scroll gunk-browser">
        {pinned && (
          <>
            <div className="gunk-browser__heading">Pinned to {pin.data?.project?.name ?? 'the project'}</div>
            <List className="gunk-browser__list">
              <ListItem
                className="gunk-browser__row"
                leading={pinned.state === 'ok' ? <PushPinIcon size={14} /> : <WarningIcon size={14} />}
                trailing={<span className="gunk-meta">{pinned.state === 'ok' ? (pinned.app ? 'app' : 'doc') : pinned.state}</span>}
                onClick={() => onPick(pinned.alias, pinned.app)}
              >
                <span className="gunk-browser__title">{pinned.title}</span>
                {pinned.message && <span className="gunk-meta">{pinned.message}</span>}
              </ListItem>
            </List>
          </>
        )}
        {refs.length > 0 && (
          <>
            <div className="gunk-browser__heading">In this thread</div>
            <List className="gunk-browser__list">
              {refs.map((r) => (
                <ListItem
                  key={r.alias}
                  className="gunk-browser__row"
                  leading={<GlobeIcon size={14} />}
                  trailing={
                    <button
                      type="button"
                      className="gunk-btn"
                      aria-label={`Forget ${r.title}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        void dispatch('gunk.forget', { thread: thread.id, ref: r.alias }, { machine: machine.id })
                      }}
                    >
                      Forget
                    </button>
                  }
                  onClick={() => onPick(r.alias, r.app)}
                >
                  <span className="gunk-browser__title">{r.title}</span>
                  <span className="gunk-meta">{r.alias}{r.app ? ' · app' : ''}</span>
                </ListItem>
              ))}
            </List>
          </>
        )}
        <div className="gunk-browser__heading">On the server</div>
        {error ? (
          <PaneMessage>{error.message}</PaneMessage>
        ) : !data ? (
          <PaneMessage>{loading ? 'Loading items…' : 'Loading…'}</PaneMessage>
        ) : data.items.length === 0 ? (
          <PaneMessage>{query.trim() ? 'No matching Gunk items.' : 'No Gunk items yet.'}</PaneMessage>
        ) : (
          <List className="gunk-browser__list">
            {data.items.map((row) => (
              <ListItem
                key={row.id}
                className="gunk-browser__row"
                leading={<GlobeIcon size={14} />}
                trailing={<span className="gunk-meta">{row.linkAccess} · {relTime(row.updatedAt)}</span>}
                onClick={() => onPick(row.ref ?? row.id, row.hasIndexHtml)}
              >
                <span className="gunk-browser__title">{row.title}</span>
                <span className="gunk-meta">
                  {row.slug ? `/${row.slug}` : row.id.slice(0, 10)}
                  {row.hasIndexHtml ? ' · app' : ''}
                  {row.fileCount ? ` · ${row.fileCount}f` : ''}
                </span>
              </ListItem>
            ))}
          </List>
        )}
      </div>
    </div>
  )
}

// ── History tab ──────────────────────────────────────────────────────────────────────────────────────────────────────

function GunkHistoryTab({
  machine,
  thread,
  itemId,
  refreshKey,
  onRestored,
}: {
  machine: MachineEntry
  thread: ThreadInfo
  itemId: string
  refreshKey: number
  onRestored: () => void
}) {
  const dispatch = useDispatch()
  const [restoring, setRestoring] = useState<number | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const { data, error, loading } = useMethod<GunkHistoryEntry[]>(
    machine.id,
    'gunk.history',
    { item: itemId, thread: thread.id },
    { enabled: usable(machine), refresh: refreshKey },
  )

  async function restore(historyId: number) {
    setRestoring(historyId)
    setErr(null)
    try {
      await dispatch('gunk.restore', { item: itemId, historyId, thread: thread.id }, { machine: machine.id })
      onRestored()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setRestoring(null)
    }
  }

  if (error) return <PaneMessage>{error.message}</PaneMessage>
  if (!data) return <PaneMessage>{loading ? 'Loading history…' : 'Loading…'}</PaneMessage>
  if (data.length === 0) return <PaneMessage>No snapshots yet (snapshots are taken at most once every 10 minutes before edits).</PaneMessage>

  return (
    <div className="gunk-pane__scroll gunk-history">
      {err && <div className="gunk-error">{err}</div>}
      <List>
        {data.map((h) => (
          <ListItem
            key={h.id}
            className="gunk-history__row"
            leading={<ArrowCounterClockwiseIcon size={14} />}
            trailing={
              <button
                type="button"
                className="gunk-btn"
                disabled={restoring === h.id}
                onClick={() => void restore(h.id)}
              >
                {restoring === h.id ? 'Restoring…' : 'Restore'}
              </button>
            }
          >
            <div className="gunk-history__line">
              <span>#{h.id} · {relTime(h.createdAt)} · {h.actor}</span>
              <span className="gunk-meta">t{h.textRev} d{h.dataRev}</span>
            </div>
            {h.preview && <div className="gunk-meta gunk-history__preview">{h.preview}</div>}
          </ListItem>
        ))}
      </List>
    </div>
  )
}

// ── Item detail pane ─────────────────────────────────────────────────────────────────────────────────────────────────

const STATE_TITLES: Record<Exclude<GunkOpenView['state'], 'ok'>, string> = {
  'missing-server': 'Not on this machine’s Gunk server',
  offline: 'Can’t reach Gunk',
  denied: 'No access',
  gone: 'Gone',
}

/** The value at a JSON pointer, client side (the Data tab's path), or undefined. */
function at(value: unknown, pointer: string): unknown {
  if (!pointer || pointer === '/') return value
  let cur: unknown = value
  for (const raw of pointer.replace(/^\//, '').split('/')) {
    const token = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    if (cur && typeof cur === 'object') cur = (cur as Record<string, unknown>)[token]
    else return undefined
  }
  return cur
}

function GunkPane({ machine, thread, pane }: PaneProps) {
  const params = (pane.params ?? {}) as { ref?: string; item?: string; title?: string; tab?: PaneTab }
  const [target, setTarget] = useState<string>((params.ref ?? params.item ?? '').trim())
  const [tab, setTab] = useState<PaneTab>(params.tab ?? 'app')
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<'view' | 'edit' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [path, setPath] = useState('')
  const [selection, setSelection] = useState('')
  const docRef = useRef<HTMLDivElement | null>(null)
  const dispatch = useDispatch()

  useEffect(() => {
    setTarget((params.ref ?? params.item ?? '').trim())
  }, [params.ref, params.item])

  useEffect(() => {
    if (params.tab) setTab(params.tab)
  }, [params.tab])

  const watches = useValue<WatchEntry[]>(machine, WATCHES_VALUE, { scope: thread.id }) ?? []
  const st = useValue<GunkThreadState>(machine, REFS_VALUE, { scope: thread.id }) ?? EMPTY_STATE

  const ok = usable(machine) && Boolean(target)
  const { data, error, loading } = useMethod<GunkOpenView>(
    machine.id,
    'gunk.open',
    { target, thread: thread.id, includeContent: tab !== 'app' },
    { enabled: ok, refresh: `${nonce}:${tab === 'app' ? 'app' : thread.activeAt}` },
  )
  const pin = useMethod<PinView>(machine.id, 'gunk.pin', { thread: thread.id }, { enabled: ok, refresh: nonce })

  const ref: RefView | undefined = data?.ref
  usePaneMention(ref ? { kind: MENTION, id: ref.alias, title: ref.title } : undefined)

  // Once resolved, the pane follows the reference, not the slug or ID it was opened with.
  useEffect(() => {
    if (data?.ref && ALIAS_RE.test(data.ref.alias) && target !== data.ref.alias) setTarget(data.ref.alias)
  }, [data?.ref?.alias])

  // The Doc tab's selection, kept as the user makes it (a click on a header button doesn't keep it).
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onChange = () => {
      const sel = document.getSelection()
      if (!sel || !docRef.current || !sel.anchorNode || !docRef.current.contains(sel.anchorNode)) return
      setSelection(sel.toString().trim())
    }
    document.addEventListener('selectionchange', onChange)
    return () => document.removeEventListener('selectionchange', onChange)
  }, [])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), 1600)
    return () => clearTimeout(timer)
  }, [copied])

  if (!usable(machine)) return <PaneMessage>Gunk extension is not active on this machine.</PaneMessage>

  if (!target) {
    return (
      <GunkBrowser
        machine={machine}
        thread={thread}
        onPick={(picked, app) => {
          setTarget(picked)
          setTab(app ? 'app' : 'doc')
        }}
      />
    )
  }

  async function run(work: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setActionError(null)
    try {
      await work()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const forget = (alias: string) => run(async () => {
    await dispatch('gunk.forget', { thread: thread.id, ref: alias }, { machine: machine.id })
    setTarget('')
  })

  if (error || (data && data.state !== 'ok')) {
    const why = data && data.state !== 'ok' ? data : undefined
    return (
      <div className="gunk-pane">
        <PaneHeader>
          <PaneAction label="All items" icon={ArrowLeftIcon} priority={60} onClick={() => setTarget('')} />
          <PaneAction label="Retry" icon={ArrowClockwiseIcon} priority={50} onClick={() => setNonce((n) => n + 1)} />
          {why?.ref && <PaneAction label="Forget" icon={XIcon} priority={40} onClick={() => void forget(why.ref!.alias)} />}
        </PaneHeader>
        <div className="gunk-pane__scroll gunk-state">
          {why ? (
            <>
              <div className="gunk-state__title"><WarningIcon size={14} /> {STATE_TITLES[why.state]}{why.ref ? `: ${why.ref.title}` : ''}</div>
              <p>{why.message}</p>
              <p className="gunk-meta">The reference is kept until you forget it; nothing is made in its place.</p>
            </>
          ) : (
            <PaneMessage>{error?.message}</PaneMessage>
          )}
          {actionError && <div className="gunk-error">{actionError}</div>}
        </div>
      </div>
    )
  }
  if (!data || data.state !== 'ok' || !ref) return <PaneMessage>{loading ? 'Opening Gunk item…' : 'Loading…'}</PaneMessage>

  const view = data
  const access = view.item.linkAccess
  const shareUrl = access === 'write' ? view.editUrl : access === 'read' ? view.viewUrl : null
  const activeWatch = watches.find((w) => w.item === view.item.id)
  const pinned = pin.data?.pin?.alias === ref.alias
  const bindings = (st.bindings ?? []).filter((b) => b.alias === ref.alias)
  const reviews = (st.reviews ?? []).filter((r) => bindings.some((b) => b.id === r.binding) && (r.state === 'pending' || r.state === 'uncertain' || r.state === 'blocked'))
  const pointer = path.trim() ? (path.trim().startsWith('/') ? path.trim() : `/${path.trim()}`) : ''

  const changeAccess = (next: LinkAccess) => next === access ? undefined : run(async () => {
    await dispatch('gunk.share', { item: ref.alias, linkAccess: next, thread: thread.id }, { machine: machine.id })
    setNonce((n) => n + 1)
  })

  const toggleWatch = () => run(() => activeWatch
    ? dispatch('gunk.unwatch', { thread: thread.id, item: ref.alias }, { machine: machine.id })
    : dispatch('gunk.watch', { thread: thread.id, item: ref.alias, wake: true }, { machine: machine.id }))

  const togglePin = () => run(async () => {
    await dispatch('gunk.pinToProject', { thread: thread.id, ...(pinned ? {} : { ref: ref.alias }) }, { machine: machine.id })
    setNonce((n) => n + 1)
  })

  const ask = () => {
    const words = [mentionRef(MENTION, ref.alias)]
    if (tab === 'data' && pointer) words.push(`at \`${pointer}\``)
    if (tab === 'doc' && selection) words.push(`\n> ${selection.split('\n').join('\n> ')}\n`)
    insertInComposer({ machine: machine.id, thread: thread.id }, `${words.join(' ')} `)
  }

  const bind = () => pointer ? run(async () => {
    const res = await dispatch('gunk.bind', { thread: thread.id, ref: ref.alias, path: pointer }, { machine: machine.id }) as { withoutId?: number }
    if (res.withoutId) setActionError(`${res.withoutId} element${res.withoutId === 1 ? '' : 's'} there without an \`id\` won’t come up for review`)
  }) : undefined

  async function onCopy(kind: 'view' | 'edit', url: string | null) {
    if (!url) return
    if (await copyText(url)) setCopied(kind)
  }

  return (
    <div className="gunk-pane">
      <PaneHeader>
        <PaneAction label="All items" icon={ArrowLeftIcon} priority={25} shrink={15} onClick={() => setTarget('')} />
        <PaneTabs label="View" options={TAB_OPTIONS} value={tab} onChange={(v) => setTab(v as PaneTab)} priority={70} />
        <PaneAction label="Ask about this" icon={ChatTextIcon} priority={58} shrink={30} onClick={ask} />
        <PaneAction
          label={activeWatch ? 'Watching' : 'Watch'}
          icon={BellIcon}
          pressed={Boolean(activeWatch)}
          priority={55}
          shrink={20}
          onClick={() => void toggleWatch()}
        />
        {pin.data?.project && (
          <PaneAction
            label={pinned ? 'Pinned' : 'Pin to project'}
            icon={PushPinIcon}
            pressed={pinned}
            priority={45}
            shrink={20}
            onClick={() => void togglePin()}
          />
        )}
        <PaneAction label="Refresh" icon={ArrowClockwiseIcon} priority={40} shrink={10} onClick={() => setNonce((n) => n + 1)} />
        <PaneAction
          label="Open in browser"
          icon={ArrowSquareOutIcon}
          priority={30}
          shrink={10}
          onClick={() => window.open(view.dashboardUrl, '_blank', 'noopener,noreferrer')}
        />
        <PaneAction label="Forget" icon={XIcon} priority={20} shrink={10} onClick={() => void forget(ref.alias)} />
      </PaneHeader>

      <PaneToolbar className="gunk-pane__bar" label="Sharing">
        <PaneTabs label="Sharing" options={ACCESS_OPTIONS} value={access} onChange={(v) => void changeAccess(v as LinkAccess)} priority={70} />
        {view.viewUrl && (
          <PaneAction
            label={copied === 'view' ? 'Copied view link' : 'Copy view link'}
            icon={copied === 'view' ? CheckIcon : CopyIcon}
            priority={55}
            onClick={() => void onCopy('view', view.viewUrl)}
          />
        )}
        {view.editUrl && (
          <PaneAction
            label={copied === 'edit' ? 'Copied edit link' : 'Copy edit link'}
            icon={copied === 'edit' ? CheckIcon : CopyIcon}
            priority={60}
            onClick={() => void onCopy('edit', view.editUrl)}
          />
        )}
        {!shareUrl && <PaneNote>Private (only you)</PaneNote>}
        {activeWatch && <PaneNote>Watching{activeWatch.pointer ? ` ${activeWatch.pointer}` : ''} ({activeWatch.status})</PaneNote>}
        {actionError && <PaneNote>{actionError}</PaneNote>}
      </PaneToolbar>

      {reviews.length > 0 && (
        <div className="gunk-reviews">
          {reviews.map((r) => (
            <div key={`${r.binding}:${r.submission}`} className="gunk-review">
              <span>
                Entry <b>{r.submission}</b> · {r.actor === 'unknown' ? 'unknown editor' : r.actor}
                {r.state !== 'pending' && ` · ${r.state}${r.why ? `: ${r.why}` : ''}`}
              </span>
              {r.state !== 'blocked' && (
                <button type="button" className="gunk-btn" onClick={() => void run(() => dispatch('gunk.deliver', { thread: thread.id, binding: r.binding, submission: r.submission }, { machine: machine.id }))}>
                  Send to thread
                </button>
              )}
              <button type="button" className="gunk-btn" onClick={() => void run(() => dispatch('gunk.dismiss', { thread: thread.id, binding: r.binding, submission: r.submission }, { machine: machine.id }))}>
                Dismiss
              </button>
            </div>
          ))}
        </div>
      )}

      {tab === 'app' && (
        <iframe
          key={`${view.ownerUrl}:${nonce}`}
          className="gunk-pane__frame"
          src={view.ownerUrl}
          title={view.item.title}
          sandbox="allow-scripts allow-forms allow-downloads allow-modals allow-popups allow-popups-to-escape-sandbox"
        />
      )}

      {tab === 'doc' && (
        <div className="gunk-pane__scroll gunk-doc" ref={docRef}>
          <div className="gunk-doc__meta">
            <span>{ref.alias}</span>
            <span>textRev {view.item.textRev}</span>
            <span>{view.files.length} file{view.files.length === 1 ? '' : 's'}</span>
          </div>
          {view.body ? <Markdown text={view.body} /> : <PaneMessage>Markdown body is empty.</PaneMessage>}
        </div>
      )}

      {tab === 'data' && (
        <div className="gunk-pane__scroll gunk-data">
          <div className="gunk-doc__meta">
            <span>dataRev {view.item.dataRev}</span>
            {view.files.length > 0 && <span>Files: {view.files.map((f) => f.path).join(', ')}</span>}
          </div>
          <div className="gunk-data__path">
            <TextField aria-label="Data path" placeholder="/path (blank: all)" value={path} onChange={(e) => setPath(e.target.value)} />
            <button type="button" className="gunk-btn" disabled={!pointer || busy} onClick={() => void bind()}>
              Take new entries here
            </button>
          </div>
          {bindings.length > 0 && (
            <List className="gunk-bindings">
              {bindings.map((b) => (
                <ListItem
                  key={b.id}
                  className="gunk-browser__row"
                  leading={<BellIcon size={14} />}
                  trailing={b.state === 'active'
                    ? <button type="button" className="gunk-btn" onClick={() => void run(() => dispatch('gunk.unbind', { thread: thread.id, binding: b.id }, { machine: machine.id }))}>Stop</button>
                    : <span className="gunk-meta">stopped</span>}
                >
                  <span className="gunk-browser__title">New entries at {b.path}</span>
                  <span className="gunk-meta">{b.state === 'active' ? 'come up here for review' : b.stopped ?? 'stopped'}</span>
                </ListItem>
              ))}
            </List>
          )}
          <pre className="gunk-json">{JSON.stringify(at(view.data ?? {}, pointer) ?? null, null, 2)}</pre>
        </div>
      )}

      {tab === 'history' && (
        <GunkHistoryTab machine={machine} thread={thread} itemId={ref.alias} refreshKey={nonce} onRestored={() => setNonce((n) => n + 1)} />
      )}
    </div>
  )
}

function GunkHeaderChip({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }) {
  const dispatch = useDispatch()
  const facts = factsOf<ThreadFacts>(thread, 'gunk')
  const watches = useValue<WatchEntry[]>(machine, WATCHES_VALUE, { scope: thread.id }) ?? []
  const canvasBoard = useValue<CanvasBoard>(machine, 'canvas.board', { scope: thread.id })
  const [sharingCanvas, setSharingCanvas] = useState(false)
  const [copiedCanvas, setCopiedCanvas] = useState(false)

  const hasCanvas = Boolean(canvasBoard?.rounds?.some((r) => (r.frames?.length ?? 0) > 0))
  const items = facts?.items ?? []
  const latest = items[0]
  const watchingCount = watches.length
  const pending = facts?.pending ?? 0
  const canvasItemId = facts?.canvasItem

  if (!usable(machine) || (!items.length && !watchingCount && !pending)) return null

  const openRef = (alias: string, title: string) =>
    void dispatch('pane.open', { thread: thread.id, kind: PANE, params: { ref: alias, title }, title }, { machine: machine.id })

  async function onShareCanvas() {
    if (!canvasBoard || sharingCanvas) return
    setSharingCanvas(true)
    try {
      const res = await dispatch('gunk.shareCanvas', { thread: thread.id, board: canvasBoard, linkAccess: 'write', openPane: true }, { machine: machine.id }) as CanvasSyncResult
      const link = res.editUrl ?? res.viewUrl ?? res.ownerUrl
      if (link && (await copyText(link))) {
        setCopiedCanvas(true)
        setTimeout(() => setCopiedCanvas(false), 2000)
      }
    } finally {
      setSharingCanvas(false)
    }
  }

  return (
    <HeaderChip
      title={latest ? `Gunk: ${latest.title}` : `Watching ${watchingCount} Gunk item${watchingCount === 1 ? '' : 's'}`}
      menu={
        <>
          {hasCanvas && (
            <ThreadMenuItem icon={ShapesIcon} onClick={() => void onShareCanvas()}>
              {sharingCanvas ? 'Syncing Canvas to Gunk…' : copiedCanvas ? 'Copied Gunk Canvas link!' : canvasItemId ? 'Sync Canvas updates to Gunk' : 'Share Canvas to Gunk'}
            </ThreadMenuItem>
          )}
          {items.map((it) => (
            <ThreadMenuItem key={it.alias} icon={GlobeIcon} onClick={() => openRef(it.alias, it.title)}>
              {it.title}
            </ThreadMenuItem>
          ))}
          {watchingCount > 0 && (
            <ThreadMenuItem icon={BellIcon} onClick={() => void dispatch('gunk.unwatch', { thread: thread.id }, { machine: machine.id })}>
              Stop all watches ({watchingCount})
            </ThreadMenuItem>
          )}
        </>
      }
    >
      {watchingCount > 0 || pending > 0 ? <BellIcon size={12} /> : <GlobeIcon size={12} />}
      <span>
        {copiedCanvas
          ? 'Link copied'
          : pending > 0
            ? `${pending} to review`
            : items.length === 1 && latest
              ? latest.title
              : items.length > 1
                ? `${items.length} Gunk items`
                : `Watching ${watchingCount}`}
      </span>
    </HeaderChip>
  )
}

function useGunkSuggestion({ machine, thread }: { machine: MachineEntry; thread: ThreadInfo }): PaneSuggestion | undefined {
  const facts = factsOf<ThreadFacts>(thread, 'gunk')
  const latest = facts?.items?.[0]
  if (!usable(machine) || !latest) return undefined
  return {
    kind: PANE,
    params: { ref: latest.alias, title: latest.title },
    title: latest.title,
    detail: latest.app ? 'Gunk app' : 'Gunk doc',
    icon: GlobeIcon,
  }
}
export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.style(`
      .gunk-pane {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
      }
      .gunk-pane__bar {
        border-bottom: 1px solid var(--superego-border, rgba(127, 127, 127, 0.2));
        padding: 4px 8px;
        gap: 6px;
      }
      .gunk-pane__frame {
        flex: 1 1 auto;
        width: 100%;
        min-height: 0;
        border: 0;
        background: transparent;
      }
      .gunk-pane__scroll {
        flex: 1 1 auto;
        min-height: 0;
        overflow: auto;
        padding: 12px 16px;
      }
      .gunk-browser__bar {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 8px 12px;
        border-bottom: 1px solid var(--superego-border, rgba(127, 127, 127, 0.2));
        color: var(--superego-muted);
      }
      .gunk-browser__bar > :last-child { flex: 1 1 auto; min-width: 0; }
      .gunk-browser__list { margin: 0; padding: 0; }
      .superego-list-item.gunk-browser__row,
      .superego-list-item.gunk-history__row {
        height: auto;
        min-height: 36px;
        padding: 7px 10px;
        align-items: flex-start;
      }
      .gunk-browser__row .superego-list-item__leading,
      .gunk-history__row .superego-list-item__leading {
        display: flex;
        align-items: center;
        height: 20px;
      }
      .gunk-browser__row .superego-list-item__body,
      .gunk-history__row .superego-list-item__body {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 2px;
        min-width: 0;
      }
      .gunk-browser__row .superego-list-item__trailing,
      .gunk-history__row .superego-list-item__trailing {
        display: flex;
        align-items: center;
        height: 20px;
      }
      .gunk-browser__title {
        display: block;
        font-weight: 500;
        line-height: 20px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .gunk-meta {
        font-size: var(--superego-text-xs, 11px);
        line-height: 16px;
        color: var(--superego-muted);
        font-family: var(--superego-mono);
      }
      .gunk-doc__meta {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin-bottom: 12px;
        padding-bottom: 8px;
        border-bottom: 1px solid var(--superego-border, rgba(127, 127, 127, 0.2));
        font-size: var(--superego-text-xs, 11px);
        color: var(--superego-muted);
        font-family: var(--superego-mono);
      }
      .gunk-json {
        margin: 0;
        font-family: var(--superego-mono);
        font-size: var(--superego-text-sm, 12px);
        white-space: pre-wrap;
        word-break: break-word;
        user-select: text;
      }
      .gunk-history__line { display: flex; justify-content: space-between; gap: 8px; }
      .gunk-history__preview { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .gunk-btn {
        height: 24px;
        padding: 0 8px;
        border: 1px solid var(--superego-border, rgba(127, 127, 127, 0.3));
        border-radius: var(--superego-radius, 6px);
        background: none;
        color: var(--superego-text);
        font: inherit;
        font-size: var(--superego-text-xs, 11px);
        cursor: pointer;
      }
      .gunk-btn:hover { background: var(--superego-hover); }
      .gunk-error { color: var(--superego-status-error, #d70015); margin-bottom: 8px; font-size: var(--superego-text-sm, 12px); }
      .gunk-browser { padding: 4px 0; }
      .gunk-browser__heading {
        padding: 8px 12px 2px;
        font-size: var(--superego-text-xs, 11px);
        color: var(--superego-muted);
      }
      .gunk-state__title { display: flex; align-items: center; gap: 6px; font-weight: 500; }
      .gunk-reviews {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 6px 8px;
        border-bottom: 1px solid var(--superego-border, rgba(127, 127, 127, 0.2));
      }
      .gunk-review { display: flex; align-items: center; gap: 6px; font-size: var(--superego-text-sm, 12px); }
      .gunk-review > span { flex: 1 1 auto; min-width: 0; }
      .gunk-data__path { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
      .gunk-data__path > :first-child { flex: 1 1 auto; min-width: 0; }
      .gunk-bindings { margin: 0 0 8px; padding: 0; }
    `)

    superego.pane(PANE, {
      title: (pane) => ((pane.params as { title?: string; item?: string } | undefined)?.title ?? (pane.params as { item?: string } | undefined)?.item ?? 'Gunk'),
      icon: GlobeIcon,
      component: GunkPane,
      menu: true,
      defaultWidth: (room) => Math.min(960, room * 0.55),
    })

    superego.slot('header.chips', GunkHeaderChip, { order: 40 })
    superego.paneSuggestion(useGunkSuggestion, { order: 25 })

    // @gunk: composer mentions: this thread's references, the project's pin, then the server's items, by reference.
    superego.composer.mention({
      kind: MENTION,
      title: 'Gunk',
      icon: GlobeIcon,
      async list({ machine, thread }, { signal }) {
        if (!usable(machine)) return []
        const rows = await call<MentionRow[]>(machine.id, 'gunk.mentionables', thread ? { thread } : {}).catch(() => undefined)
        if (signal.aborted || !rows) return []
        return rows.map((row) => ({
          id: row.alias,
          label: row.title,
          detail: row.detail,
          keywords: row.app ? 'app' : 'doc',
          order: row.order,
        }))
      },
    })

    // Open @gunk:<ref> links (and the IDs and slugs earlier mentions wrote) in the Gunk pane.
    superego.link({
      match: `${MENTION}:`,
      open(href, where) {
        const id = decodeURIComponent(href.slice(MENTION.length + 1))
        if (!where.thread || !where.machine) return 'Open it from a thread'
        return superego.dispatch(
          'pane.open',
          { thread: where.thread, kind: PANE, params: ALIAS_RE.test(id) ? { ref: id } : { item: id }, title: id },
          { machine: where.machine },
        ).then(() => undefined, (e: Error) => e.message)
      },
      target: (href) => `Gunk ${decodeURIComponent(href.slice(MENTION.length + 1))}`,
    })

    // Claim links pointing at the configured Gunk server (or default gunk.work) and open them in the Gunk pane.
    let configuredUrl = DEFAULT_URL
    superego.link({
      match(href, kind) {
        if (kind !== 'link') return false
        return parseGunkUrl(href, configuredUrl) !== null
      },
      async open(href, where) {
        const parsed = parseGunkUrl(href, configuredUrl)
        if (!parsed) return 'Not a Gunk item URL'
        if (!where.thread || !where.machine) {
          window.open(href, '_blank', 'noopener,noreferrer')
          return
        }
        await superego.dispatch(
          'pane.open',
          { thread: where.thread, kind: PANE, params: { item: parsed.item }, title: parsed.item },
          { machine: where.machine },
        )
      },
    })

    // Track configured URL from daemon's live value whenever a machine connects.
    const ConfigWatcher = ({ machine }: { machine: MachineEntry; thread: ThreadInfo }) => {
      const cfg = useValue<GunkConfigInfo>(machine, 'gunk.config')
      useEffect(() => {
        if (cfg?.url) configuredUrl = cfg.url
      }, [cfg?.url])
      return null
    }
    superego.slot('header.chips', ConfigWatcher, { order: 999 })

    // Compact tool rows
    superego.tool('gunk_push', {
      icon: GlobeIcon,
      verbs: ['Pushed', 'Pushing', 'Push failed'],
      subject: ({ call, result }) => String((result?.details as { title?: string } | undefined)?.title ?? call.arguments.title ?? call.arguments.path ?? 'Gunk app'),
      meta: ({ result }) => {
        const d = result?.details as { files?: number; linkAccess?: string } | undefined
        if (!d) return undefined
        const parts: string[] = []
        if (d.files) parts.push(`${d.files} file${d.files === 1 ? '' : 's'}`)
        if (d.linkAccess && d.linkAccess !== 'none') parts.push(d.linkAccess)
        return parts.join(' · ') || undefined
      },
      phrase: (n) => (n === 1 ? 'pushed a Gunk item' : `pushed ${n} Gunk items`),
    })

    superego.tool('gunk_create', {
      icon: SparkleIcon,
      verbs: ['Created', 'Creating', 'Create failed'],
      subject: ({ call }) => String(call.arguments.title ?? 'Gunk item'),
      meta: ({ result }) => {
        const access = (result?.details as { linkAccess?: string } | undefined)?.linkAccess
        return access && access !== 'none' ? access : undefined
      },
      phrase: (n) => (n === 1 ? 'created a Gunk item' : `created ${n} Gunk items`),
    })

    superego.tool('gunk_get', {
      icon: FileTextIcon,
      verbs: ['Read', 'Reading', 'Read failed'],
      subject: ({ call, result }) => String((result?.details as { title?: string } | undefined)?.title ?? call.arguments.item ?? 'Gunk item'),
      meta: ({ call }) => (call.arguments.pointer ? String(call.arguments.pointer) : undefined),
      phrase: (n) => (n === 1 ? 'read a Gunk item' : `read ${n} Gunk items`),
    })

    superego.tool('gunk_text_replace', {
      icon: FileTextIcon,
      verbs: ['Edited', 'Editing', 'Edit failed'],
      subject: ({ call }) => String(call.arguments.item ?? 'Gunk doc'),
      phrase: (n) => (n === 1 ? 'edited a Gunk doc' : `edited ${n} Gunk docs`),
    })

    superego.tool('gunk_data_patch', {
      icon: GlobeIcon,
      verbs: ['Updated', 'Updating', 'Update failed'],
      subject: ({ call }) => `${call.arguments.item ?? 'item'}${call.arguments.pointer ? ` ${call.arguments.pointer}` : ''}`,
      meta: ({ call }) => String(call.arguments.op ?? ''),
      phrase: (n) => (n === 1 ? 'updated Gunk data' : `updated Gunk data ${n} times`),
    })

    superego.tool('gunk_share', {
      icon: GlobeIcon,
      verbs: ['Shared', 'Updating sharing', 'Share failed'],
      subject: ({ call, result }) => String((result?.details as { title?: string } | undefined)?.title ?? call.arguments.item ?? 'Gunk item'),
      meta: ({ call, result }) => String((result?.details as { linkAccess?: string } | undefined)?.linkAccess ?? call.arguments.linkAccess ?? ''),
      phrase: (n) => (n === 1 ? 'updated Gunk sharing' : `updated Gunk sharing ${n} times`),
    })

    superego.tool('gunk_watch', {
      icon: BellIcon,
      verbs: ['Watching', 'Starting watch', 'Watch failed'],
      subject: ({ call, result }) => String((result?.details as { title?: string } | undefined)?.title ?? call.arguments.item ?? 'Gunk item'),
      meta: ({ call }) => (call.arguments.pointer ? String(call.arguments.pointer) : undefined),
      phrase: (n) => (n === 1 ? 'watched a Gunk item' : `watched ${n} Gunk items`),
    })

    superego.tool('gunk_unwatch', {
      icon: BellIcon,
      verbs: ['Stopped watching', 'Stopping watch', 'Unwatch failed'],
      subject: ({ call }) => String(call.arguments.item ?? 'all Gunk items'),
      phrase: (n) => (n === 1 ? 'stopped watching a Gunk item' : `stopped watching ${n} Gunk items`),
    })

    superego.tool('gunk_open_pane', {
      icon: GlobeIcon,
      verbs: ['Opened', 'Opening', 'Open failed'],
      subject: ({ call, result }) => String((result?.details as { title?: string } | undefined)?.title ?? call.arguments.item ?? 'Gunk item'),
      phrase: (n) => (n === 1 ? 'opened a Gunk item' : `opened ${n} Gunk items`),
    })
  },
})
