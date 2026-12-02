// What Studio is, for both halves (spread into each), the canvas's shape, and the words the agent reads: the text of a
// send and its payload are made here, so the dialog's preview and the message sent are the same.

/** A thread's canvas, kept with the thread (`superego.state`) and published as a live value scoped by its id. */
export const CANVAS = 'studio.canvas'
/** The pane: the thread's iteration canvas. */
export const PANE = 'studio'

export const about = {
  name: 'studio', version: '0.1.0', api: '^5.47', title: 'Studio',
  panes: { [PANE]: "the thread's iteration canvas: the brief, then each round's cards and captured frames, top to bottom, with the user's marks on them; no params" },
}

/** Where a frame's page is laid out when it's captured, and its colour scheme. */
export type Viewport = { width: number; height: number }
export type Scheme = 'light' | 'dark'

export type Frame = {
  /** `r1a`: its round's number and its letter. */
  id: string
  letter: string
  label: string
  url: string
  viewport: Viewport
  scheme: Scheme
  /** The snapshot's file (in the extension's folder), once captured. */
  snapshot?: string
  /** When it was captured (ms). */
  captured?: number
  /** Capturing now. */
  capturing?: boolean
  /** Why it couldn't be captured. */
  error?: string
  /** The round after picked it to go on with, or dropped it. */
  pick?: 'chosen' | 'dropped'
}

/** The agent's card in a round: "My read: …", "Questions", "Done: …", as Markdown. */
export type Card = { id: string; text: string }

export type Round = {
  /** `brief`, or `r1`, `r2`… */
  id: string
  /** 0 for the brief. */
  n: number
  /** "Directions", "Merge A and B", "In a lane"; the brief's is "The ask". */
  kind: string
  at: number
  /** The brief's: what the user asked, as a sticky note. */
  ask?: string
  cards: Card[]
  frames: Frame[]
  /** The frames it builds on (ids); none: the round before's chosen frames, else its card. */
  from?: string[]
}

/** Where a mark is: in fractions of its frame (0–1 inside it; a note beside a frame goes past). */
export type Ellipse = { kind: 'ellipse'; x: number; y: number; w: number; h: number }
export type Pen = { kind: 'pen'; points: [number, number][] }
export type Note = { kind: 'note'; x: number; y: number }
export type Shape = Ellipse | Pen | Note

export type Mark = {
  id: string
  frame: string
  shape: Shape
  text?: string
  /** pending until sent; sent until the agent resolves it. */
  status: 'pending' | 'sent' | 'resolved'
  at: number
  /** The round the canvas was at when it was sent. */
  sentIn?: number
  /** The agent's note as it resolved it: "Round 5 takes this on." */
  note?: string
}

export type Canvas = {
  /** What the canvas is about, in a word or two: "deck-proofs". */
  title: string
  rounds: Round[]
  marks: Mark[]
  /** For mark ids. */
  seq: number
}

export const EMPTY: Canvas = { title: '', rounds: [], marks: [], seq: 0 }

export const DEFAULT_VIEWPORT: Viewport = { width: 1280, height: 800 }

// ── Finding things ─────────────────────────────────────────────────────────────────────────────────────────────────

export function frameOf(canvas: Canvas, id: string): { round: Round; frame: Frame } | undefined {
  for (const round of canvas.rounds) {
    const frame = round.frames.find((f) => f.id === id)
    if (frame) return { round, frame }
  }
  return undefined
}

export const lastRound = (canvas: Canvas) => canvas.rounds.reduce((n, r) => Math.max(n, r.n), 0)
export const pending = (canvas: Canvas) => canvas.marks.filter((m) => m.status === 'pending')

/** A frame named for people: its label, else its letter and round. */
export const frameName = (round: Round, frame: Frame) => frame.label || `${frame.letter} of round ${round.n}`

// ── What a send says ────────────────────────────────────────────────────────────────────────────────────────────────

const pct = (f: number) => `${Math.round(f * 100)}%`
const quote = (text: string) => `“${text.trim()}”`
const inside = (x: number, y: number) => x >= 0 && x <= 1 && y >= 0 && y <= 1

/** The middle of what a mark covers, in its frame's fractions. */
export function centreOf(shape: Shape): [number, number] {
  if (shape.kind === 'note') return [shape.x, shape.y]
  if (shape.kind === 'ellipse') return [shape.x + shape.w / 2, shape.y + shape.h / 2]
  const xs = shape.points.map((p) => p[0])
  const ys = shape.points.map((p) => p[1])
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]
}

/** One mark as a line: where it is and what it says. */
export function describeMark(canvas: Canvas, mark: Mark): string {
  const found = frameOf(canvas, mark.frame)
  const name = found ? `“${frameName(found.round, found.frame)}”` : mark.frame
  const where = found ? ` (round ${found.round.n})` : ''
  const { shape } = mark
  const said = mark.text?.trim() ? `: ${quote(mark.text)}` : ''
  if (shape.kind === 'note') {
    return inside(shape.x, shape.y)
      ? `On ${name}${where}, ${pct(shape.x)} across and ${pct(shape.y)} down${said}`
      : `Note near ${name}${where}${said}`
  }
  if (shape.kind === 'ellipse') {
    const span = (a: number, b: number) => `${pct(Math.max(0, a))}–${pct(Math.min(1, b))}`
    return `Circled on ${name}${where}, ${span(shape.x, shape.x + shape.w)} across and ${span(shape.y, shape.y + shape.h)} down${said}`
  }
  const [x, y] = centreOf(shape)
  return `Drew on ${name}${where}, around ${pct(x)} across and ${pct(y)} down${said}`
}

/** The picture a send attaches: its file name. */
export const pictureName = (round: number) => `marks-round-${round}.png`

export type Outbox = {
  /** The marks it sends, in order. */
  marks: string[]
  /** The message, as the agent reads it (without the payload). */
  text: string
  payload: Payload
}

export type Payload = {
  canvas: string
  round: number
  marks: {
    id: string
    kind: Shape['kind']
    on: { id: string; name: string; round: number; source: { url: string; viewport: string; scheme: Scheme; captured?: string } } | { id: string }
    at: { x: number; y: number }
    shape: Shape
    text?: string
  }[]
}

/** What sending the pending marks says, or undefined when there are none. `picture`: whether one goes with it. */
export function outbox(canvas: Canvas, { picture }: { picture: boolean }): Outbox | undefined {
  const marks = pending(canvas)
  if (!marks.length) return undefined
  const round = lastRound(canvas)
  const title = canvas.title || 'the canvas'
  const lines = marks.map((m, i) => `${i + 1}. ${describeMark(canvas, m)}`)
  const text = [
    `${marks.length} new mark${marks.length === 1 ? '' : 's'} on ${title}, round ${round}:`,
    '',
    ...lines,
    '',
    "Each marked frame's URL and viewport are in the payload, so you can open it live.",
    ...(picture ? [`Attached: ${pictureName(round)}: each marked frame with its marks drawn on.`] : []),
    'Answer in a new round with studio_add, and resolve each mark with studio_resolve.',
  ].join('\n')
  const payload: Payload = {
    canvas: title,
    round,
    marks: marks.map((m) => {
      const found = frameOf(canvas, m.frame)
      const [x, y] = centreOf(m.shape)
      return {
        id: m.id,
        kind: m.shape.kind,
        on: found
          ? {
            id: found.frame.id, name: frameName(found.round, found.frame), round: found.round.n,
            source: {
              url: found.frame.url, viewport: `${found.frame.viewport.width}x${found.frame.viewport.height}`, scheme: found.frame.scheme,
              ...(found.frame.captured ? { captured: new Date(found.frame.captured).toISOString() } : {}),
            },
          }
          : { id: m.frame },
        at: { x: round2(x), y: round2(y) },
        shape: m.shape,
        ...(m.text?.trim() ? { text: m.text.trim() } : {}),
      }
    }),
  }
  return { marks: marks.map((m) => m.id), text, payload }
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** How the payload's block starts, for the window to know it. */
export const PAYLOAD_HEAD = 'Payload:\n```json studio-payload\n'

/** The payload as the agent is given it, after the words. */
export const payloadBlock = (box: Outbox) => `${PAYLOAD_HEAD}${JSON.stringify(box.payload, null, 2)}\n\`\`\``
