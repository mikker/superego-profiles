// gunk, UI half: the `gunk` pane (item browser when opened without an item; App/Doc/Data/History tabs + share/watch
// controls when viewing an item), @gunk: composer mentions, link handler for Gunk URLs, header chip, pane suggestion,
// and compact tool rows.
import { useEffect, useState } from 'react'
import {
  ArrowClockwiseIcon, ArrowCounterClockwiseIcon, ArrowLeftIcon, ArrowSquareOutIcon, BellIcon, call, CheckIcon, CopyIcon,
  defineUiExtension, factsOf, FileTextIcon, GlobeIcon, has, HeaderChip, List, ListItem, MagnifyingGlassIcon, Markdown,
  PaneAction, PaneHeader, PaneMessage, PaneNote, PaneTabs, PaneToolbar, ShapesIcon, SparkleIcon, TextField, ThreadMenuItem,
  useDispatch, useMethod, usePaneMention, useValue,
  type MachineEntry, type PaneProps, type PaneSuggestion, type ThreadInfo,
} from 'superego/ui'
import {
  about, DEFAULT_URL, MENTION, PANE, parseGunkUrl, WATCHES_VALUE,
  type CanvasBoard, type CanvasSyncResult, type GunkConfigInfo, type GunkHistoryEntry, type GunkIndexRow,
  type GunkOpenResult, type LinkAccess, type ThreadFacts, type WatchEntry,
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
  onPick,
}: {
  machine: MachineEntry
  onPick: (row: GunkIndexRow) => void
}) {
  const [query, setQuery] = useState('')
  const [nonce, setNonce] = useState(0)
  const { data, error, loading } = useMethod<{ items: GunkIndexRow[]; cursor: string | null }>(
    machine.id,
    'gunk.list',
    { q: query.trim() || undefined, limit: 80 },
    { enabled: usable(machine), refresh: `${nonce}:${query}` },
  )

  return (
    <div className="gunk-pane">
      <PaneHeader>
        <PaneNote>{data ? `${data.items.length} items` : 'Gunk'}</PaneNote>
        <PaneAction
          label="Refresh"
          icon={ArrowClockwiseIcon}
          priority={40}
          shrink={10}
          onClick={() => setNonce((n) => n + 1)}
        />
      </PaneHeader>
      <div className="gunk-browser__bar">
        <MagnifyingGlassIcon size={14} />
        <TextField
          aria-label="Search Gunk items"
          placeholder="Search items…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="gunk-pane__scroll">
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
                onClick={() => onPick(row)}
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

function GunkPane({ machine, thread, pane }: PaneProps) {
  const params = (pane.params ?? {}) as { item?: string; title?: string; tab?: PaneTab }
  const [selectedItem, setSelectedItem] = useState<string>(params.item?.trim() ?? '')
  const [tab, setTab] = useState<PaneTab>(params.tab ?? 'app')
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<'view' | 'edit' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const dispatch = useDispatch()

  useEffect(() => {
    const next = params.item?.trim() ?? ''
    setSelectedItem(next)
  }, [params.item])

  useEffect(() => {
    if (params.tab) setTab(params.tab)
  }, [params.tab])

  const watches = useValue<WatchEntry[]>(machine, WATCHES_VALUE, { scope: thread.id }) ?? []

  const ok = usable(machine) && Boolean(selectedItem)
  const { data, error, loading } = useMethod<GunkOpenResult>(
    machine.id,
    'gunk.open',
    { item: selectedItem, thread: thread.id, includeContent: tab !== 'app' },
    { enabled: ok, refresh: `${nonce}:${tab === 'app' ? 'app' : thread.activeAt}` },
  )

  usePaneMention(
    data
      ? { kind: MENTION, id: data.item.slug ?? data.item.id, title: data.item.title }
      : undefined,
  )

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), 1600)
    return () => clearTimeout(timer)
  }, [copied])

  if (!usable(machine)) return <PaneMessage>Gunk extension is not active on this machine.</PaneMessage>

  if (!selectedItem) {
    return (
      <GunkBrowser
        machine={machine}
        onPick={(row) => {
          setSelectedItem(row.id)
          setTab(row.hasIndexHtml ? 'app' : 'doc')
        }}
      />
    )
  }

  if (error) {
    return (
      <div className="gunk-pane">
        <PaneHeader>
          <PaneAction label="All items" icon={ArrowLeftIcon} priority={60} onClick={() => setSelectedItem('')} />
        </PaneHeader>
        <PaneMessage>{error.message}</PaneMessage>
      </div>
    )
  }
  if (!data) return <PaneMessage>{loading ? 'Opening Gunk item…' : 'Loading…'}</PaneMessage>

  const access = data.item.linkAccess
  const shareUrl = access === 'write' ? data.editUrl : access === 'read' ? data.viewUrl : null
  const activeWatch = watches.find((w) => w.item === data.item.id)

  async function changeAccess(next: LinkAccess) {
    if (next === access || busy) return
    setBusy(true)
    setActionError(null)
    try {
      await dispatch('gunk.share', { item: data!.item.id, linkAccess: next, thread: thread.id }, { machine: machine.id })
      setNonce((n) => n + 1)
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function toggleWatch() {
    if (busy) return
    setBusy(true)
    setActionError(null)
    try {
      if (activeWatch) {
        await dispatch('gunk.unwatch', { thread: thread.id, item: data!.item.id }, { machine: machine.id })
      } else {
        await dispatch('gunk.watch', { thread: thread.id, item: data!.item.id, wake: true }, { machine: machine.id })
      }
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function onCopy(kind: 'view' | 'edit', url: string | null) {
    if (!url) return
    if (await copyText(url)) setCopied(kind)
  }

  return (
    <div className="gunk-pane">
      <PaneHeader>
        <PaneAction
          label="All items"
          icon={ArrowLeftIcon}
          priority={25}
          shrink={15}
          onClick={() => setSelectedItem('')}
        />
        <PaneTabs
          label="View"
          options={TAB_OPTIONS}
          value={tab}
          onChange={(v) => setTab(v as PaneTab)}
          priority={70}
        />
        <PaneAction
          label={activeWatch ? 'Watching' : 'Watch'}
          icon={BellIcon}
          pressed={Boolean(activeWatch)}
          priority={55}
          shrink={20}
          onClick={() => void toggleWatch()}
        />
        <PaneAction
          label="Refresh"
          icon={ArrowClockwiseIcon}
          priority={40}
          shrink={10}
          onClick={() => setNonce((n) => n + 1)}
        />
        <PaneAction
          label="Open in browser"
          icon={ArrowSquareOutIcon}
          priority={30}
          shrink={10}
          onClick={() => window.open(data.dashboardUrl, '_blank', 'noopener,noreferrer')}
        />
      </PaneHeader>

      <PaneToolbar className="gunk-pane__bar" label="Sharing">
        <PaneTabs
          label="Sharing"
          options={ACCESS_OPTIONS}
          value={access}
          onChange={(v) => void changeAccess(v as LinkAccess)}
          priority={70}
        />
        {data.viewUrl && (
          <PaneAction
            label={copied === 'view' ? 'Copied view link' : 'Copy view link'}
            icon={copied === 'view' ? CheckIcon : CopyIcon}
            priority={55}
            onClick={() => void onCopy('view', data.viewUrl)}
          />
        )}
        {data.editUrl && (
          <PaneAction
            label={copied === 'edit' ? 'Copied edit link' : 'Copy edit link'}
            icon={copied === 'edit' ? CheckIcon : CopyIcon}
            priority={60}
            onClick={() => void onCopy('edit', data.editUrl)}
          />
        )}
        {!shareUrl && <PaneNote>Private (only you)</PaneNote>}
        {activeWatch && (
          <PaneNote>
            Watching{activeWatch.pointer ? ` ${activeWatch.pointer}` : ''} ({activeWatch.status})
          </PaneNote>
        )}
        {actionError && <PaneNote>{actionError}</PaneNote>}
      </PaneToolbar>

      {tab === 'app' && (
        <iframe
          key={`${data.ownerUrl}:${nonce}`}
          className="gunk-pane__frame"
          src={data.ownerUrl}
          title={data.item.title}
          sandbox="allow-scripts allow-forms allow-downloads allow-modals allow-popups allow-popups-to-escape-sandbox"
        />
      )}

      {tab === 'doc' && (
        <div className="gunk-pane__scroll gunk-doc">
          <div className="gunk-doc__meta">
            <span>{data.item.slug ? `/${data.item.slug}` : data.item.id}</span>
            <span>textRev {data.item.textRev}</span>
            <span>{data.files.length} file{data.files.length === 1 ? '' : 's'}</span>
          </div>
          {data.body ? (
            <Markdown text={data.body} />
          ) : (
            <PaneMessage>Markdown body is empty.</PaneMessage>
          )}
        </div>
      )}

      {tab === 'data' && (
        <div className="gunk-pane__scroll gunk-data">
          <div className="gunk-doc__meta">
            <span>dataRev {data.item.dataRev}</span>
            {data.files.length > 0 && <span>Files: {data.files.map((f) => f.path).join(', ')}</span>}
          </div>
          <pre className="gunk-json">{JSON.stringify(data.data ?? {}, null, 2)}</pre>
        </div>
      )}

      {tab === 'history' && (
        <GunkHistoryTab
          machine={machine}
          thread={thread}
          itemId={data.item.id}
          refreshKey={nonce}
          onRestored={() => setNonce((n) => n + 1)}
        />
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
  const canvasItemId = facts?.canvasItem

  if (!usable(machine) || (!items.length && !watchingCount && !hasCanvas)) return null

  const openItem = (id: string, title: string) =>
    void dispatch('pane.open', { thread: thread.id, kind: PANE, params: { item: id, title }, title }, { machine: machine.id })

  async function onShareCanvas() {
    if (!canvasBoard || sharingCanvas) return
    setSharingCanvas(true)
    try {
      const res = await dispatch('gunk.shareCanvas', {
        thread: thread.id,
        board: canvasBoard,
        linkAccess: 'write',
        openPane: true,
      }, { machine: machine.id }) as CanvasSyncResult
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
      title={latest ? `Gunk: ${latest.title}` : hasCanvas ? 'Share Canvas to Gunk' : `Watching ${watchingCount} Gunk item${watchingCount === 1 ? '' : 's'}`}
      menu={
        <>
          {hasCanvas && (
            <ThreadMenuItem
              icon={ShapesIcon}
              onClick={() => void onShareCanvas()}
            >
              {sharingCanvas
                ? 'Syncing Canvas to Gunk…'
                : copiedCanvas
                  ? 'Copied Gunk Canvas link!'
                  : canvasItemId
                    ? 'Sync Canvas updates to Gunk'
                    : 'Share Canvas to Gunk'}
            </ThreadMenuItem>
          )}
          {items.map((it) => {
            const w = watches.find((x) => x.item === it.id)
            return (
              <ThreadMenuItem
                key={it.id}
                icon={w ? BellIcon : GlobeIcon}
                onClick={() => openItem(it.id, it.title)}
              >
                {it.title} ({it.linkAccess}{w ? ' · watching' : ''})
              </ThreadMenuItem>
            )
          })}
          {watchingCount > 0 && (
            <ThreadMenuItem
              icon={BellIcon}
              onClick={() => void dispatch('gunk.unwatch', { thread: thread.id }, { machine: machine.id })}
            >
              Stop all watches ({watchingCount})
            </ThreadMenuItem>
          )}
        </>
      }
    >
      {watchingCount > 0 ? <BellIcon size={12} /> : hasCanvas && !items.length ? <ShapesIcon size={12} /> : <GlobeIcon size={12} />}
      <span>
        {copiedCanvas
          ? 'Link copied'
          : items.length === 1 && latest
            ? latest.title
            : items.length > 1
              ? `${items.length} Gunk items`
              : watchingCount > 0
                ? `Watching ${watchingCount}`
                : 'Share Canvas'}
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
    params: { item: latest.id, title: latest.title },
    title: latest.title,
    detail: latest.hasIndexHtml ? 'Gunk app' : 'Gunk doc',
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

    // @gunk: composer mention completion
    superego.composer.mention({
      kind: MENTION,
      title: 'Gunk',
      icon: GlobeIcon,
      async list({ machine }, { signal }) {
        if (!usable(machine)) return []
        const res = await call<{ items: GunkIndexRow[] }>(machine.id, 'gunk.list', { limit: 100 }).catch(() => undefined)
        if (signal.aborted || !res) return []
        return res.items.map((row) => ({
          id: row.slug ?? row.id,
          label: row.title,
          detail: row.slug ? `/${row.slug}` : row.id.slice(0, 10),
          keywords: [...row.tags, row.linkAccess, row.hasIndexHtml ? 'app' : 'doc'].join(' '),
          order: Date.parse(row.updatedAt) || 0,
        }))
      },
    })

    // Open @gunk:<id> links in the Gunk pane
    superego.link({
      match: `${MENTION}:`,
      open(href, where) {
        const item = decodeURIComponent(href.slice(MENTION.length + 1))
        if (!where.thread || !where.machine) return 'Open it from a thread'
        return superego.dispatch(
          'pane.open',
          { thread: where.thread, kind: PANE, params: { item }, title: item },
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
