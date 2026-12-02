// studio, UI half: the Iteration canvas, a pane of the thread's canvas. An infinite canvas (pan with a drag or the
// wheel, zoom with a pinch or ⌘-wheel, Fit) with the rounds top to bottom, curves from what each builds on, a toolbar
// to mark frames (ellipse, pen, sticky note), a minimap, a round navigator, and Send to thread with a preview of what
// the agent reads. Frames show their snapshot; one at a time can go live (a web view) or open in a web pane.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import {
  ArrowSquareOutIcon, Button, call, CameraIcon, CheckIcon, Chip, CodeIcon, CircleIcon, CursorIcon, defineUiExtension, HandIcon, has, Markdown,
  NotePencilIcon, PaneMessage, PencilSimpleIcon, ShapesIcon, SparkleIcon, useDispatch, useLocalState, useMethod, useTabNote, useValue, WebView,
  type MachineEntry, type PaneProps, type ThreadInfo,
} from 'superego/ui'
import { canCompose, compose } from './compose.ts'
import {
  anchorOf, bodyOf, CARD_H, connectors, FRAME_HEAD, frameNear, layout, toFrame, toWorld,
  type Layout, type Rect,
} from './layout.ts'
import { about, CANVAS, PANE, PAYLOAD_HEAD, pending, type Canvas, type Frame, type Mark, type Outbox, type Payload, type Shape } from './shared.ts'

type Tool = 'select' | 'hand' | 'note' | 'pen' | 'ellipse'
type View = { x: number; y: number; z: number }

const TOOLS: { id: Tool; label: string; key: string; icon: ReactNode }[] = [
  { id: 'select', label: 'Select', key: 'v', icon: <CursorIcon size={15} /> },
  { id: 'hand', label: 'Hand', key: 'h', icon: <HandIcon size={15} /> },
  { id: 'note', label: 'Sticky note', key: 'n', icon: <NotePencilIcon size={15} /> },
  { id: 'pen', label: 'Pen', key: 'p', icon: <PencilSimpleIcon size={15} /> },
  { id: 'ellipse', label: 'Ellipse', key: 'o', icon: <CircleIcon size={15} /> },
]

const MIN_Z = 0.1
const MAX_Z = 3
const clampZ = (z: number) => Math.min(MAX_Z, Math.max(MIN_Z, z))

const usable = (machine: MachineEntry) => machine.state === 'connected' && has(machine, 'ext:studio')

const when = (ms: number) => {
  const d = new Date(ms)
  const today = new Date().toDateString() === d.toDateString()
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return today ? time : `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`
}

/** Heights of what the canvas measures (cards, the ask), by key, kept as they change. */
function useHeights(): [Record<string, number>, (key: string) => (el: HTMLElement | null) => void] {
  const [heights, setHeights] = useState<Record<string, number>>({})
  const observers = useRef(new Map<string, ResizeObserver>())
  useEffect(() => () => { for (const o of observers.current.values()) o.disconnect() }, [])
  const measure = useCallback((key: string) => (el: HTMLElement | null) => {
    observers.current.get(key)?.disconnect()
    observers.current.delete(key)
    if (!el || typeof ResizeObserver === 'undefined') return
    const o = new ResizeObserver(() => {
      const h = el.offsetHeight
      setHeights((all) => all[key] === h ? all : { ...all, [key]: h })
    })
    o.observe(el)
    observers.current.set(key, o)
  }, [])
  return [heights, measure]
}

// ── The pane ────────────────────────────────────────────────────────────────────────────────────────────────────────

function StudioPane({ machine, thread }: PaneProps) {
  const canvas = useValue<Canvas>(machine, CANVAS, { scope: thread.id })
  const waiting = canvas ? pending(canvas).length : 0
  useTabNote(waiting ? <span className="studio-tabnote">{waiting}</span> : null, String(waiting))
  if (!has(machine, 'ext:studio')) return <PaneMessage>Studio isn't set up on {machine.label}.</PaneMessage>
  if (machine.state !== 'connected') return <PaneMessage>{machine.label} is offline.</PaneMessage>
  if (!canvas) return <PaneMessage>Loading…</PaneMessage>
  return <Board machine={machine} thread={thread} canvas={canvas} />
}

type Draft = { kind: 'ellipse'; x0: number; y0: number; x1: number; y1: number } | { kind: 'pen'; points: [number, number][] } | { kind: 'pan'; sx: number; sy: number; view: View }

function Board({ machine, thread, canvas }: { machine: MachineEntry; thread: ThreadInfo; canvas: Canvas }) {
  const dispatch = useDispatch()
  const act = useCallback((id: string, params: Record<string, unknown>) =>
    dispatch(id, { thread: thread.id, ...params }, { machine: machine.id }) as Promise<unknown>, [dispatch, machine.id, thread.id])

  const [heights, measure] = useHeights()
  const l = useMemo(() => layout(canvas, heights), [canvas, heights])
  const paths = useMemo(() => connectors(canvas, l), [canvas, l])

  const box = useRef<HTMLDivElement>(null)
  // Its size, once laid out (0 until then).
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    read()
    if (typeof ResizeObserver === 'undefined') return
    const o = new ResizeObserver(read)
    o.observe(el)
    return () => o.disconnect()
  }, [])

  const [saved, setSaved] = useLocalState<View | null>(`studio.view.v2.${thread.id}`, null)
  const [view, setViewState] = useState<View>(() => saved ?? { x: 40, y: 70, z: 1 })
  const setView = useCallback((next: View | ((v: View) => View)) => setViewState((v) => {
    const n = typeof next === 'function' ? next(v) : next
    return { ...n, z: clampZ(n.z) }
  }), [])
  useEffect(() => { const t = setTimeout(() => setSaved(view), 300); return () => clearTimeout(t) }, [view, setSaved])

  const fit = useCallback(() => {
    if (!l.width || !size.w) return
    const z = clampZ(Math.min((size.w - 80) / l.width, (size.h - 150) / Math.max(l.height, 1), 1))
    setView({ z, x: (size.w - l.width * z) / 2, y: 64 })
  }, [l.width, l.height, size, setView])

  /** Bring a round to the top, zoomed to fit its width (100% at most). */
  const goTo = useCallback((i: number) => {
    const r = l.rounds[i]
    if (!r || !size.w) return
    const width = Math.max(...[r.title, r.ask, ...r.cards, ...r.frames].filter((p): p is Rect => Boolean(p)).map((p) => p.x + p.w))
    const z = clampZ(Math.min(1, (size.w - 100) / Math.max(width, 1)))
    setView({ z, x: Math.max(40, (size.w - width * z) / 2), y: 70 - r.top * z })
  }, [l, size.w, setView])

  // A first look fits the width; a round the agent adds is brought into view.
  const rounds = canvas.rounds.length
  const seen = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!size.w || !rounds) return
    if (seen.current === undefined) {
      seen.current = rounds
      if (!saved) fit()
      return
    }
    if (rounds > seen.current) goTo(rounds - 1)
    seen.current = rounds
  }, [rounds, size.w])

  const [tool, setTool] = useState<Tool>('select')
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [selected, setSelected] = useState<string | undefined>()
  const [live, setLive] = useState<string | undefined>()
  const [draft, setDraft] = useState<Draft | undefined>()
  const [noteDraft, setNoteDraft] = useState<{ frame: string; x: number; y: number } | undefined>()
  const [editing, setEditing] = useState<string | undefined>()
  const [toast, setToast] = useState<string | undefined>()
  const [sending, setSending] = useState(false)
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(undefined), 3200); return () => clearTimeout(t) }, [toast])
  const fail = useCallback((error: unknown) => setToast((error as Error).message), [])

  const toWorldPoint = (clientX: number, clientY: number): [number, number] => {
    const r = box.current!.getBoundingClientRect()
    return [(clientX - r.left - view.x) / view.z, (clientY - r.top - view.y) / view.z]
  }

  // The wheel: pan, or zoom about the pointer with a pinch or ⌘/⌃.
  useEffect(() => {
    const el = box.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('[data-studio-scroll]')) return
      e.preventDefault()
      const r = el.getBoundingClientRect()
      const px = e.clientX - r.left
      const py = e.clientY - r.top
      if (e.ctrlKey || e.metaKey) {
        setView((v) => {
          const z = clampZ(v.z * Math.exp(-e.deltaY * 0.01))
          return { z, x: px - (px - v.x) * (z / v.z), y: py - (py - v.y) * (z / v.z) }
        })
      } else {
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }))
      }
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [setView])

  const zoomBy = (factor: number) => setView((v) => {
    const z = clampZ(v.z * factor)
    const cx = size.w / 2
    const cy = size.h / 2
    return { z, x: cx - (cx - v.x) * (z / v.z), y: cy - (cy - v.y) * (z / v.z) }
  })

  const panning = tool === 'hand' || spaceHeld

  function down(e: ReactPointerEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement
    if (target.closest('[data-studio-stop]')) return
    // Keep the focus where it goes (a note's field), not on what was pressed.
    e.preventDefault()
    if (tool !== 'note') box.current?.focus({ preventScroll: true })
    const [wx, wy] = toWorldPoint(e.clientX, e.clientY)
    const onBackground = !target.closest('[data-studio-item]')
    if (e.button === 1 || panning || (tool === 'select' && onBackground)) {
      if (tool === 'select' && onBackground) setSelected(undefined)
      e.currentTarget.setPointerCapture(e.pointerId)
      setDraft({ kind: 'pan', sx: e.clientX, sy: e.clientY, view })
      return
    }
    if (e.button !== 0) return
    if (tool === 'ellipse') { e.currentTarget.setPointerCapture(e.pointerId); setDraft({ kind: 'ellipse', x0: wx, y0: wy, x1: wx, y1: wy }) }
    if (tool === 'pen') { e.currentTarget.setPointerCapture(e.pointerId); setDraft({ kind: 'pen', points: [[wx, wy]] }) }
    if (tool === 'note') {
      const near = frameNear(l, wx, wy)
      if (!near) { setToast('Notes go on or beside a frame.'); return }
      const [fx, fy] = toFrame(near.body, wx, wy)
      setNoteDraft({ frame: near.item.id, x: fx, y: fy })
      setTool('select')
    }
  }

  function move(e: ReactPointerEvent<HTMLDivElement>) {
    if (!draft) return
    if (draft.kind === 'pan') { setView({ ...draft.view, x: draft.view.x + e.clientX - draft.sx, y: draft.view.y + e.clientY - draft.sy }); return }
    const [wx, wy] = toWorldPoint(e.clientX, e.clientY)
    if (draft.kind === 'ellipse') setDraft({ ...draft, x1: wx, y1: wy })
    else {
      const last = draft.points.at(-1)!
      if (Math.hypot(wx - last[0], wy - last[1]) * view.z > 2) setDraft({ ...draft, points: [...draft.points, [wx, wy]] })
    }
  }

  function up() {
    const d = draft
    setDraft(undefined)
    if (!d || d.kind === 'pan') return
    let shape: Shape | undefined
    let frame: string | undefined
    if (d.kind === 'ellipse') {
      const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1), w = Math.abs(d.x1 - d.x0), h = Math.abs(d.y1 - d.y0)
      if (w * view.z < 6 || h * view.z < 6) return
      const near = frameNear(l, x + w / 2, y + h / 2)
      if (!near) { setToast('Marks go on frames.'); return }
      const [fx, fy] = toFrame(near.body, x, y)
      shape = { kind: 'ellipse', x: r3(fx), y: r3(fy), w: r3(w / near.body.w), h: r3(h / near.body.h) }
      frame = near.item.id
    } else {
      if (d.points.length < 2) return
      const near = frameNear(l, d.points[0]![0], d.points[0]![1])
      if (!near) { setToast('Marks go on frames.'); return }
      shape = { kind: 'pen', points: d.points.map(([x, y]) => toFrame(near.body, x, y).map(r3) as [number, number]) }
      frame = near.item.id
    }
    void act('studio.mark', { frame, shape }).then((r) => setSelected((r as { id: string }).id), fail)
  }

  function key(e: ReactKeyboardEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('textarea, input')) return
    if (e.key === ' ') { setSpaceHeld(true); e.preventDefault(); return }
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const t = TOOLS.find((t) => t.key === e.key.toLowerCase())
    if (t) { setTool(t.id); e.preventDefault(); return }
    if ((e.key === 'Backspace' || e.key === 'Delete') && selected) {
      const m = canvas.marks.find((m) => m.id === selected)
      if (m?.status === 'pending') { void act('studio.unmark', { mark: m.id }).catch(fail); setSelected(undefined) }
      e.preventDefault()
    }
    if (e.key === 'Escape') { setTool('select'); setSelected(undefined); setDraft(undefined) }
    if (e.key === '0' || e.key === '1') { fit(); e.preventDefault() }
  }

  const goLive = (id: string | undefined) => {
    if (id && live && live !== id) setToast('One frame is live at a time; the other went back to its snapshot.')
    setLive(id)
  }

  const waiting = pending(canvas)
  const number = new Map(waiting.map((m, i) => [m.id, i + 1]))
  const empty = !canvas.rounds.length

  return (
    <div className={`studio is-${panning ? 'hand' : tool}${draft?.kind === 'pan' ? ' is-panning' : ''}`} ref={box} tabIndex={0} data-focus
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDraft(undefined)}
      onKeyDown={key} onKeyUp={(e) => { if (e.key === ' ') setSpaceHeld(false) }}>
      <div className="studio__world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
        <svg className="studio__links" aria-hidden>
          <defs>
            <marker id="studio-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,1 L9,5 L0,9" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </marker>
          </defs>
          {paths.map((d, i) => <path key={i} d={d} markerEnd="url(#studio-arrow)" />)}
        </svg>
        {l.rounds.map((r) => (
          <section key={r.round.id} className="studio-round" aria-label={r.round.n ? `Round ${r.round.n}` : 'Brief'}>
            <header className="studio-round__title" style={pos(r.title)}>
              <b>{r.round.n ? `Round ${r.round.n}` : 'Brief'}</b><span>{r.round.kind}</span><span>{when(r.round.at)}</span>
            </header>
            {r.ask && (
              <div className="studio-sticky is-ask" style={{ ...pos(r.ask), height: 'auto' }} ref={measure(`ask:${r.round.id}`)} data-studio-item>
                {r.ask.item}
              </div>
            )}
            {r.cards.map((c) => (
              <article key={c.item.id} className="studio-card" style={{ ...pos(c), height: 'auto' }} ref={measure(`card:${c.item.id}`)} data-studio-item>
                <div className="studio-card__who"><SparkleIcon size={11} weight="fill" /> Agent</div>
                <Markdown text={c.item.text} compact />
              </article>
            ))}
            {r.frames.map((f) => (
              <FrameBox key={f.item.id} machine={machine} thread={thread} placed={f} live={live === f.item.id}
                onLive={goLive} act={act} fail={fail} />
            ))}
          </section>
        ))}
        <Ink canvas={canvas} l={l} draft={draft} selected={selected} number={number} />
        {canvas.marks.filter((m) => m.shape.kind === 'note').map((m) => (
          <NoteMark key={m.id} mark={m} l={l} n={number.get(m.id)} selected={selected === m.id} editing={editing === m.id}
            onSelect={() => { if (tool === 'select') setSelected(m.id) }}
            onEdit={() => { if (m.status === 'pending') setEditing(m.id) }}
            onDone={(text) => {
              setEditing(undefined)
              if (text === undefined || text === (m.text ?? '')) return
              void act(text.trim() ? 'studio.editMark' : 'studio.unmark', { mark: m.id, ...(text.trim() ? { text } : {}) }).catch(fail)
            }} />
        ))}
        {canvas.marks.filter((m) => m.shape.kind !== 'note' && (m.note || number.has(m.id))).map((m) => (
          <MarkTag key={m.id} mark={m} l={l} n={number.get(m.id)} />
        ))}
        {noteDraft && (() => {
          const body = bodyOf(l, noteDraft.frame)
          if (!body) return null
          const [x, y] = toWorld(body, noteDraft.x, noteDraft.y)
          return (
            <div className="studio-sticky is-note is-draft" style={{ left: x, top: y }} data-studio-stop>
              <NoteField initial="" onDone={(text) => {
                setNoteDraft(undefined)
                if (text?.trim()) void act('studio.mark', { frame: noteDraft.frame, shape: { kind: 'note', x: r3(noteDraft.x), y: r3(noteDraft.y) }, text }).catch(fail)
              }} />
            </div>
          )
        })()}
      </div>

      {empty && <div className="studio__empty">The agent puts the brief and each round here.</div>}

      <div className="studio__head" data-studio-stop>
        <b>{canvas.title || 'Canvas'}</b>
        <span>{waiting.length ? `${waiting.length} to send` : 'Nothing to send'}</span>
        <Button variant={waiting.length ? 'primary' : 'ghost'} disabled={!waiting.length} onClick={() => setSending(true)}>Send to thread</Button>
      </div>
      {toast && <div className="studio__toast" role="status">{toast}</div>}

      {!empty && <Navigator l={l} view={view} size={size} goTo={goTo} />}

      <div className="studio__tools" role="toolbar" aria-label="Tools" data-studio-stop>
        {TOOLS.map((t) => (
          <button key={t.id} type="button" className={tool === t.id ? 'is-on' : ''} aria-pressed={tool === t.id}
            title={`${t.label} (${t.key.toUpperCase()})`} aria-label={t.label} onClick={() => setTool(t.id)}>{t.icon}</button>
        ))}
      </div>

      <div className="studio__corner" data-studio-stop>
        {!empty && <Minimap canvas={canvas} l={l} view={view} size={size} onJump={(x, y) => setView((v) => ({ ...v, x: size.w / 2 - x * v.z, y: size.h / 2 - y * v.z }))} />}
        <div className="studio__zoom">
          <button type="button" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>−</button>
          <span>{Math.round(view.z * 100)}%</span>
          <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>+</button>
          <button type="button" onClick={fit}>Fit</button>
        </div>
      </div>

      {sending && (
        <SendDialog machine={machine} thread={thread} canvas={canvas} onClose={() => setSending(false)}
          onSent={(n) => { setSending(false); setToast(`Sent ${n} mark${n === 1 ? '' : 's'} to ${thread.title || 'the thread'}`) }} />
      )}
    </div>
  )
}

const r3 = (n: number) => Math.round(n * 1000) / 1000
const pos = (r: Rect) => ({ left: r.x, top: r.y, width: r.w, height: r.h })

// ── A frame ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function FrameBox({ machine, thread, placed, live, onLive, act, fail }: {
  machine: MachineEntry; thread: ThreadInfo; placed: Rect & { item: Frame; body: Rect }; live: boolean
  onLive(id: string | undefined): void; act(id: string, params: Record<string, unknown>): Promise<unknown>; fail(error: unknown): void
}) {
  const f = placed.item
  const dispatch = useDispatch()
  const shot = useMethod<{ data: string; mimeType: string }>(machine.id, 'studio.snapshot', { thread: thread.id, frame: f.id },
    { enabled: usable(machine) && Boolean(f.snapshot), refresh: f.captured })
  const src = shot.data && f.snapshot ? `data:${shot.data.mimeType};base64,${shot.data.data}` : undefined
  const state = live ? 'Live' : f.capturing ? 'Capturing…' : f.pick === 'dropped' ? 'Dropped' : f.error ? 'Not captured' : 'Snapshot'
  const scale = placed.body.w / f.viewport.width
  return (
    <figure className={`studio-frame${f.pick ? ` is-${f.pick}` : ''}${live ? ' is-live' : ''}`} style={pos(placed)} data-studio-item>
      <div className="studio-frame__switch" data-studio-stop>
        <button type="button" className={live ? '' : 'is-on'} onClick={() => onLive(undefined)}>Snapshot</button>
        <button type="button" className={live ? 'is-on' : ''} onClick={() => onLive(f.id)}>Live</button>
        <button type="button" onClick={() => void dispatch('pane.open', { thread: thread.id, kind: 'browser', params: { url: f.url } }, { machine: machine.id }).catch(fail)}>
          Open in web pane <ArrowSquareOutIcon size={11} />
        </button>
        <button type="button" aria-label="Capture again" title="Capture again" onClick={() => void act('studio.recapture', { frame: f.id }).catch(fail)}><CameraIcon size={12} /></button>
      </div>
      <div className="studio-frame__head" style={{ height: FRAME_HEAD }}>
        <span className="studio-frame__url" title={f.url}>{f.url.replace(/^https?:\/\//, '')}</span>
        <span className="studio-frame__state">{state}</span>
      </div>
      <div className="studio-frame__body" style={{ height: placed.body.h }}>
        {live
          ? (
            <div className="studio-frame__live" style={{ width: f.viewport.width, height: f.viewport.height, transform: `scale(${scale})` }} data-studio-stop>
              <WebView src={f.url} partition="browser" title={f.label || f.url} sandbox="allow-scripts allow-forms allow-same-origin" sized />
            </div>
          )
          : src
            ? <img src={src} alt={f.label || f.url} draggable={false} />
            : <div className="studio-frame__none">{f.capturing ? 'Capturing…' : f.error ?? ''}</div>}
      </div>
      <figcaption><b>{f.letter}</b> {f.label}</figcaption>
    </figure>
  )
}

// ── Marks ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Ellipses and strokes, and what's being drawn, over everything. */
function Ink({ canvas, l, draft, selected, number }: { canvas: Canvas; l: Layout; draft: Draft | undefined; selected?: string; number: Map<string, number> }) {
  return (
    <svg className="studio__ink" aria-hidden>
      {canvas.marks.map((m) => {
        const body = bodyOf(l, m.frame)
        if (!body || m.shape.kind === 'note') return null
        const cls = `studio-ink is-${m.status}${selected === m.id ? ' is-selected' : ''}`
        if (m.shape.kind === 'ellipse') {
          const [x, y] = toWorld(body, m.shape.x, m.shape.y)
          const w = m.shape.w * body.w
          const h = m.shape.h * body.h
          return <ellipse key={m.id} className={cls} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} />
        }
        return <polyline key={m.id} className={cls} points={m.shape.points.map(([fx, fy]) => toWorld(body, fx, fy).join(',')).join(' ')} />
      })}
      {draft?.kind === 'ellipse' && (
        <ellipse className="studio-ink is-pending" cx={(draft.x0 + draft.x1) / 2} cy={(draft.y0 + draft.y1) / 2} rx={Math.abs(draft.x1 - draft.x0) / 2} ry={Math.abs(draft.y1 - draft.y0) / 2} />
      )}
      {draft?.kind === 'pen' && <polyline className="studio-ink is-pending" points={draft.points.map((p) => p.join(',')).join(' ')} />}
    </svg>
  )
}

function NoteMark({ mark, l, n, selected, editing, onSelect, onEdit, onDone }: {
  mark: Mark; l: Layout; n?: number; selected: boolean; editing: boolean; onSelect(): void; onEdit(): void; onDone(text: string | undefined): void
}) {
  const at = anchorOf(l, mark)
  if (!at) return null
  return (
    <div className={`studio-sticky is-note is-${mark.status}${selected ? ' is-selected' : ''}`} style={{ left: at[0], top: at[1] }}
      data-studio-item data-studio-stop={editing ? '' : undefined}
      onPointerDown={(e) => { if (!editing) { e.stopPropagation(); onSelect() } }} onDoubleClick={onEdit}>
      {n && <span className="studio-badge">{n}</span>}
      {mark.status === 'resolved' && <CheckIcon className="studio-sticky__check" size={12} weight="bold" aria-label="Resolved" />}
      {editing ? <NoteField initial={mark.text ?? ''} onDone={onDone} /> : <div className="studio-sticky__text">{mark.text}</div>}
      {mark.note && <div className="studio-sticky__reply"><SparkleIcon size={10} weight="fill" /> {mark.note}</div>}
      {mark.status === 'sent' && <div className="studio-sticky__sent">Sent</div>}
    </div>
  )
}

/** An ellipse's or a stroke's number while pending, and the agent's note once resolved. */
function MarkTag({ mark, l, n }: { mark: Mark; l: Layout; n?: number }) {
  const at = anchorOf(l, mark)
  if (!at) return null
  return (
    <div className={`studio-tag is-${mark.status}`} style={{ left: at[0], top: at[1] }}>
      {n && <span className="studio-badge">{n}</span>}
      {mark.note && <span className="studio-tag__note"><CheckIcon size={10} weight="bold" /> {mark.note}</span>}
    </div>
  )
}

function NoteField({ initial, onDone }: { initial: string; onDone(text: string | undefined): void }) {
  const [text, setText] = useState(initial)
  const done = useRef(false)
  const finish = (value: string | undefined) => { if (done.current) return; done.current = true; onDone(value) }
  return (
    <textarea className="studio-sticky__field" autoFocus value={text} placeholder="Note" aria-label="Note" rows={3}
      onChange={(e) => setText(e.currentTarget.value)} onBlur={() => finish(text)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(text) }
        if (e.key === 'Escape') { e.preventDefault(); finish(undefined) }
      }} />
  )
}

// ── Finding your way ────────────────────────────────────────────────────────────────────────────────────────────────

function Navigator({ l, view, size, goTo }: { l: Layout; view: View; size: { w: number; h: number }; goTo(i: number): void }) {
  // The round whose top is nearest the view's top third.
  const at = (size.h / 3 - view.y) / view.z
  let current = 0
  l.rounds.forEach((r, i) => { if (r.top <= at) current = i })
  return (
    <nav className="studio__nav" aria-label="Rounds" data-studio-stop>
      {l.rounds.map((r, i) => (
        <button key={r.round.id} type="button" className={i === current ? 'is-on' : ''} onClick={() => goTo(i)}>
          <span className="studio__nav-label"><b>{r.round.n ? `Round ${r.round.n}` : 'Brief'}</b> {when(r.round.at)}</span>
          <span className="studio__nav-tick" />
        </button>
      ))}
    </nav>
  )
}

const MINI_W = 150
const MINI_H = 96

function Minimap({ canvas, l, view, size, onJump }: { canvas: Canvas; l: Layout; view: View; size: { w: number; h: number }; onJump(x: number, y: number): void }) {
  const pad = 40
  const W = l.width + pad * 2
  const H = l.height + pad * 2
  const s = Math.min(MINI_W / W, MINI_H / H)
  const at = (x: number, y: number) => ({ x: (x + pad) * s, y: (y + pad) * s })
  // The view, kept to the map's edges.
  const x0 = Math.max(-pad, -view.x / view.z), y0 = Math.max(-pad, -view.y / view.z)
  const x1 = Math.min(l.width + pad, (size.w - view.x) / view.z), y1 = Math.min(l.height + pad, (size.h - view.y) / view.z)
  const vp = { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) }
  const notes = canvas.marks.filter((m) => m.shape.kind === 'note').flatMap((m) => { const a = anchorOf(l, m); return a ? [a] : [] })
  return (
    <svg className="studio__mini" width={MINI_W} height={MINI_H} role="img" aria-label="Minimap"
      onPointerDown={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        onJump((e.clientX - r.left) / s - pad, (e.clientY - r.top) / s - pad)
      }}>
      {l.rounds.flatMap((r) => [
        ...(r.ask ? [<rect key={`a${r.round.id}`} className="is-sticky" {...rect(at, r.ask)} />] : []),
        ...r.cards.map((c) => <rect key={c.item.id} className="is-card" {...rect(at, { ...c, h: c.h || CARD_H })} />),
        ...r.frames.map((f) => <rect key={f.item.id} className={`is-frame${f.item.pick ? ` is-${f.item.pick}` : ''}`} {...rect(at, f)} />),
      ])}
      {notes.map(([x, y], i) => <rect key={i} className="is-sticky" {...rect(at, { x, y, w: 180, h: 70 })} />)}
      <rect className="is-view" {...rect(at, vp)} />
    </svg>
  )
}

const rect = (at: (x: number, y: number) => { x: number; y: number }, r: Rect) => {
  const p = at(r.x, r.y)
  return { x: p.x, y: p.y, width: Math.max(1, r.w * (at(1, 0).x - at(0, 0).x)), height: Math.max(1, r.h * (at(1, 0).x - at(0, 0).x)) }
}

// ── Sending ─────────────────────────────────────────────────────────────────────────────────────────────────────────

type OutboxAnswer = Outbox | null

function SendDialog({ machine, thread, canvas, onClose, onSent }: {
  machine: MachineEntry; thread: ThreadInfo; canvas: Canvas; onClose(): void; onSent(n: number): void
}) {
  const picture = useMemo(canCompose, [])
  const box = useMethod<OutboxAnswer>(machine.id, 'studio.outbox', { thread: thread.id, picture }, { refresh: canvas.seq })
  const [tab, setTab] = useState<'prose' | 'json'>('prose')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const dispatch = useDispatch()
  const data = box.data

  async function send() {
    if (!data) return
    setBusy(true)
    setError(undefined)
    try {
      const marks = canvas.marks.filter((m) => data.marks.includes(m.id))
      const image = picture
        ? await compose(canvas, marks, (frame) => call<{ data: string; mimeType: string }>(machine.id, 'studio.snapshot', { thread: thread.id, frame })
          .then((s) => `data:${s.mimeType};base64,${s.data}`))
        : undefined
      const staged = image ? await call<{ id: string }>(machine.id, 'studio.stage', { thread: thread.id, data: image }) : undefined
      const { sent } = await dispatch('studio.send', { thread: thread.id, ...(staged ? { picture: staged.id } : {}) }, { machine: machine.id }) as { sent: number }
      onSent(sent)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close.current() } }
    window.addEventListener('keydown', esc, true)
    return () => window.removeEventListener('keydown', esc, true)
  }, [])

  // Drawn over the canvas, not as a window dialog: it's about what's on it, and stays above a live frame's page.
  return (
    <div className="studio-send" data-studio-stop data-superego-overlay onPointerDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="studio-send__box" role="dialog" aria-modal aria-label="Send to thread">
        <header className="studio-send__head">
          <b>Send to thread</b><span>{thread.title}</span>
          <button type="button" className="studio-send__cancel" onClick={onClose}>Cancel <kbd>esc</kbd></button>
        </header>
        <div className="studio-send__tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'prose'} className={tab === 'prose' ? 'is-on' : ''} onClick={() => setTab('prose')}>As the agent reads it</button>
          <button type="button" role="tab" aria-selected={tab === 'json'} className={tab === 'json' ? 'is-on' : ''} onClick={() => setTab('json')}>Payload (JSON)</button>
        </div>
        <pre className="studio-send__text superego-selectable" data-studio-scroll>
          {box.error ? box.error.message : !data ? (box.loading ? 'Loading…' : 'Nothing to send.') : tab === 'prose' ? data.text : JSON.stringify(data.payload, null, 2)}
        </pre>
        <footer className="studio-send__foot">
          <span>{error ?? (picture ? 'One message, with a picture' : 'One message')}</span>
          <Button variant="primary" disabled={!data || busy} onClick={() => void send()}>{busy ? 'Sending…' : 'Send'}</Button>
        </footer>
      </div>
    </div>
  )
}

// ── Look ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const STYLES = `
.studio {
  --studio-paper: color-mix(in oklab, var(--superego-bg) 90%, #e9d9b8);
  --studio-card: var(--superego-raised, var(--superego-bg));
  --studio-sticky: color-mix(in oklab, #f9dc6a 62%, var(--superego-bg));
  --studio-orange: #e5873a;
  --studio-line: color-mix(in oklab, var(--superego-muted) 55%, transparent);
  position: relative; flex: 1; min-height: 0; height: 100%; overflow: hidden; outline: none;
  background: var(--studio-paper); font-family: var(--superego-font); color: var(--superego-text); user-select: none;
  touch-action: none;
}
.studio.is-hand, .studio.is-select { cursor: default; }
.studio.is-hand { cursor: grab; }
.studio.is-panning { cursor: grabbing; }
.studio.is-note, .studio.is-pen, .studio.is-ellipse { cursor: crosshair; }
.studio__world { position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform; }
.studio__world > section, .studio__world > div, .studio__world > svg, .studio-round > * { position: absolute; }
.studio__links, .studio__ink { left: 0; top: 0; width: 1px; height: 1px; overflow: visible; pointer-events: none; }
.studio__links { color: var(--studio-line); }
.studio__links path { fill: none; stroke: var(--studio-line); stroke-width: 1.25; }
.studio__ink { z-index: 3; }
.studio-ink { fill: none; stroke: var(--studio-orange); stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; opacity: .9; }
.studio-ink.is-sent { opacity: .7; }
.studio-ink.is-resolved { opacity: .35; }
.studio-ink.is-selected { stroke-width: 5; opacity: 1; filter: drop-shadow(0 0 3px color-mix(in oklab, var(--studio-orange) 60%, transparent)); }

.studio-round__title { display: flex; gap: 10px; align-items: baseline; font-size: 13px; white-space: nowrap; color: var(--superego-muted); }
.studio-round__title b { color: var(--superego-text); font-weight: 600; }
.studio-card { box-sizing: border-box; padding: 12px 14px; border-radius: 10px; background: var(--studio-card);
  border: 1px solid var(--superego-border); box-shadow: 0 1px 2px rgb(0 0 0 / .04); font-size: 13px; line-height: 1.45; }
.studio-card__who { display: flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--superego-muted); margin-bottom: 4px; }
.studio-card p { margin: 0 0 6px; }
.studio-card ol, .studio-card ul { margin: 2px 0 6px; padding-left: 20px; }

.studio-sticky { box-sizing: border-box; padding: 10px 12px; background: var(--studio-sticky); border-radius: 3px;
  box-shadow: 0 1px 1px rgb(0 0 0 / .06), 0 6px 14px -6px rgb(0 0 0 / .25); font-size: 13px; line-height: 1.4; white-space: pre-wrap; }
.studio-sticky.is-ask { font-size: 14px; }
.studio-sticky.is-note { width: 190px; z-index: 4; }
.studio-sticky.is-note.is-resolved { opacity: .85; }
.studio-sticky.is-selected { outline: 2px solid var(--studio-orange); outline-offset: 2px; }
.studio-sticky__check { position: absolute; top: 7px; right: 7px; color: color-mix(in oklab, var(--superego-text) 60%, transparent); }
.studio-sticky__reply { margin-top: 8px; padding-top: 6px; border-top: 1px solid color-mix(in oklab, var(--superego-text) 12%, transparent);
  font-size: 12px; color: color-mix(in oklab, var(--superego-text) 70%, transparent); }
.studio-sticky__sent { margin-top: 6px; font-size: 11px; color: color-mix(in oklab, var(--superego-text) 50%, transparent); }
.studio-sticky__field { display: block; width: 100%; box-sizing: border-box; border: 0; padding: 0; margin: 0; resize: none; outline: none;
  background: transparent; font: inherit; color: inherit; min-height: 56px; }
.studio-badge { position: absolute; top: -9px; left: -9px; width: 18px; height: 18px; border-radius: 50%; background: var(--studio-orange);
  color: #fff; font-size: 11px; font-weight: 700; display: grid; place-items: center; z-index: 1; }
.studio-tag { z-index: 4; pointer-events: none; }
.studio-tag__note { position: absolute; left: 14px; top: -10px; white-space: nowrap; font-size: 12px; padding: 4px 8px; border-radius: 3px;
  background: var(--studio-sticky); box-shadow: 0 4px 10px -5px rgb(0 0 0 / .3); }

.studio-frame { margin: 0; box-sizing: border-box; }
.studio-frame__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 10px; box-sizing: border-box;
  border: 1px solid var(--superego-border); border-bottom: 0; border-radius: 8px 8px 0 0; background: var(--studio-card);
  font-size: 11.5px; color: var(--superego-muted); }
.studio-frame__url { font-family: var(--superego-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.studio-frame__state { flex: none; }
.studio-frame.is-live .studio-frame__state { color: var(--superego-text); font-weight: 600; }
.studio-frame__body { position: relative; overflow: hidden; border: 1px solid var(--superego-border); border-radius: 0 0 8px 8px;
  background: color-mix(in oklab, var(--studio-card) 80%, var(--studio-paper)); }
.studio-frame__body img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top; }
.studio-frame__live { transform-origin: 0 0; position: absolute; left: 0; top: 0; }
.studio-frame__live > * { width: 100%; height: 100%; }
.studio-frame__none { display: grid; place-items: center; height: 100%; padding: 16px; box-sizing: border-box; text-align: center;
  font-size: 12px; color: var(--superego-muted); }
.studio-frame.is-chosen .studio-frame__head, .studio-frame.is-chosen .studio-frame__body { border-color: var(--studio-orange); }
.studio-frame.is-chosen { border-radius: 10px; box-shadow: 0 0 0 3px color-mix(in oklab, var(--studio-orange) 22%, transparent); }
.studio-frame.is-dropped { opacity: .45; }
.studio-frame figcaption { margin-top: 8px; font-size: 12px; color: var(--superego-muted); }
.studio-frame figcaption b { color: var(--superego-text); font-weight: 600; margin-right: 6px; }
.studio-frame__switch { position: absolute; top: -34px; left: 50%; transform: translateX(-50%); display: none; gap: 2px; padding: 3px;
  border-radius: 8px; background: var(--studio-card); border: 1px solid var(--superego-border); white-space: nowrap; z-index: 5; }
.studio-frame:hover .studio-frame__switch, .studio-frame.is-live .studio-frame__switch { display: flex; }
.studio-frame__switch button { all: unset; display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 5px;
  font-size: 12px; color: var(--superego-muted); }
.studio-frame__switch button:hover { background: var(--superego-hover); color: var(--superego-text); }
.studio-frame__switch button.is-on { background: var(--superego-selected, var(--superego-hover)); color: var(--superego-text); }

.studio__empty { position: absolute; inset: 0; display: grid; place-items: center; color: var(--superego-muted); font-size: 13px; pointer-events: none; }
.studio__head { position: absolute; left: 12px; top: 12px; display: flex; align-items: center; gap: 10px; padding: 4px 4px 4px 12px;
  border-radius: 10px; background: var(--studio-card); border: 1px solid var(--superego-border); font-size: 13px;
  box-shadow: 0 4px 14px -8px rgb(0 0 0 / .25); }
.studio__head span { color: var(--superego-muted); }
.studio__toast { position: absolute; top: 62px; left: 50%; transform: translateX(-50%); padding: 7px 12px; border-radius: 8px; font-size: 12.5px;
  background: color-mix(in oklab, var(--superego-text) 88%, transparent); color: var(--superego-bg); z-index: 10; max-width: 70%; }
.studio__tools { position: absolute; bottom: 14px; left: 50%; transform: translateX(-50%); display: flex; gap: 2px; padding: 4px;
  border-radius: 10px; background: var(--studio-card); border: 1px solid var(--superego-border); box-shadow: 0 4px 14px -8px rgb(0 0 0 / .25); }
.studio__tools button { all: unset; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 7px; color: var(--superego-muted); }
.studio__tools button:hover { background: var(--superego-hover); color: var(--superego-text); }
.studio__tools button.is-on { background: color-mix(in oklab, var(--studio-orange) 18%, transparent); color: var(--superego-text); }
.studio__corner { position: absolute; right: 14px; bottom: 14px; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
.studio__mini { display: block; border-radius: 10px; background: var(--studio-card); border: 1px solid var(--superego-border); padding: 6px; }
.studio__mini rect { fill: color-mix(in oklab, var(--superego-muted) 30%, transparent); }
.studio__mini rect.is-frame { fill: color-mix(in oklab, var(--superego-muted) 55%, transparent); }
.studio__mini rect.is-chosen { fill: var(--studio-orange); }
.studio__mini rect.is-dropped { fill: color-mix(in oklab, var(--superego-muted) 20%, transparent); }
.studio__mini rect.is-sticky { fill: var(--studio-sticky); }
.studio__mini rect.is-view { fill: none; stroke: var(--superego-text); stroke-width: 1; }
.studio__zoom { display: flex; align-items: center; gap: 2px; padding: 3px; border-radius: 9px; background: var(--studio-card);
  border: 1px solid var(--superego-border); font-size: 12px; }
.studio__zoom span { min-width: 40px; text-align: center; font-variant-numeric: tabular-nums; }
.studio__zoom button { all: unset; padding: 2px 7px; border-radius: 6px; color: var(--superego-muted); }
.studio__zoom button:hover { background: var(--superego-hover); color: var(--superego-text); }
.studio__nav { position: absolute; right: 14px; top: 50%; transform: translateY(-50%); display: flex; flex-direction: column; gap: 2px;
  padding: 6px 4px; border-radius: 10px; border: 1px solid transparent; }
.studio__nav:hover { background: var(--studio-card); border-color: var(--superego-border); }
.studio__nav button { all: unset; display: flex; align-items: center; justify-content: flex-end; gap: 8px; height: 18px; padding: 0 4px; font-size: 12px; }
.studio__nav-label { display: none; color: var(--superego-muted); white-space: nowrap; }
.studio__nav-label b { color: var(--superego-text); font-weight: 500; }
.studio__nav:hover .studio__nav-label { display: inline; }
.studio__nav-tick { width: 10px; height: 1.5px; background: color-mix(in oklab, var(--superego-muted) 70%, transparent); border-radius: 1px; }
.studio__nav button.is-on .studio__nav-tick { width: 18px; background: var(--superego-text); }

.studio-send { position: absolute; inset: 0; z-index: 20; display: grid; place-items: center; padding: 24px;
  background: color-mix(in oklab, var(--superego-text) 22%, transparent); }
.studio-send__box { width: min(680px, 100%); box-sizing: border-box; padding: 16px; border-radius: 14px; background: var(--studio-card);
  box-shadow: 0 20px 50px -20px rgb(0 0 0 / .45); display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
.studio-send__head { display: flex; align-items: baseline; gap: 8px; }
.studio-send__head span { color: var(--superego-muted); }
.studio-send__cancel { all: unset; margin-left: auto; color: var(--superego-muted); font-size: 12.5px; }
.studio-send__cancel:hover { color: var(--superego-text); }
.studio-send__cancel kbd { font: inherit; font-size: 11px; opacity: .7; }
.studio-send__tabs { align-self: flex-start; display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px; border: 1px solid var(--superego-border); }
.studio-send__tabs button { all: unset; padding: 3px 9px; border-radius: 6px; font-size: 12.5px; color: var(--superego-muted); }
.studio-send__tabs button.is-on { background: var(--superego-hover); color: var(--superego-text); }
.studio-send__text { margin: 0; padding: 12px 14px; border-radius: 8px; background: var(--superego-hover); font-family: var(--superego-mono);
  font-size: 12px; line-height: 1.55; white-space: pre-wrap; max-height: 50vh; overflow: auto; }
.studio-send__foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.studio-send__foot span { font-size: 12.5px; color: var(--superego-muted); }
.studio-tabnote { font-variant-numeric: tabular-nums; color: var(--studio-orange, #e5873a); }
`

export default defineUiExtension({
  ...about,
  setup(superego) {
    superego.pane(PANE, { title: 'Iteration canvas', icon: ShapesIcon, component: StudioPane, menu: true, defaultWidth: (room: number) => Math.round(room * 0.6) })
    superego.style(STYLES)
    // A send's payload goes to the agent after its words; under the message, it's a chip (its JSON on hover).
    superego.composer.sentWith<Payload>({
      read(blocks) {
        const found = blocks.flatMap((b, i) => b.type === 'text' && b.text?.startsWith(PAYLOAD_HEAD) ? [i] : [])
        if (!found.length) return undefined
        const items = found.flatMap((i) => {
          try { return [JSON.parse(blocks[i]!.text!.slice(PAYLOAD_HEAD.length).replace(/\n```$/, '')) as Payload] } catch { return [] }
        })
        return { items, blocks: found }
      },
      component: ({ items }) => <>{items.map((p, i) => (
        <Chip key={i} icon={<CodeIcon size={12} />} title={JSON.stringify(p, null, 2)}>Payload: {p.marks.length} mark{p.marks.length === 1 ? '' : 's'}</Chip>
      ))}</>,
    })
  },
})
