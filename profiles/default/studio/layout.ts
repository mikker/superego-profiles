// Where everything on the canvas goes, in world units (CSS pixels at 100%): each round a row, top to bottom, its title,
// its cards in a column and its frames beside them; the brief a sticky note and the agent's read. Pure, so the pane,
// the minimap and the picture a send attaches agree.
import { frameOf, type Canvas, type Frame, type Mark, type Round } from './shared.ts'

export const FRAME_W = 400
/** A frame's strip above its page: its URL and state. */
export const FRAME_HEAD = 30
/** Its label under it. */
const LABEL_H = 30
const CARD_W = 300
const STICKY_W = 230
const BRIEF_CARD_W = 420
const GAP = 48
const TITLE_H = 40
const ROUND_GAP = 150
const CARD_GAP = 16
/** A card's height until it's been measured. */
export const CARD_H = 140

export type Rect = { x: number; y: number; w: number; h: number }
export type Placed<T> = Rect & { item: T }

export type RoundLayout = {
  round: Round
  title: Rect
  ask?: Placed<string>
  cards: Placed<Round['cards'][number]>[]
  /** Each frame's whole box (its strip and page); `body` is the page. */
  frames: (Placed<Frame> & { body: Rect })[]
  /** Its top and bottom. */
  top: number
  bottom: number
}

export type Layout = { rounds: RoundLayout[]; width: number; height: number }

/** Measured heights, by `card:<id>` and `ask:<round>`. */
export type Heights = Record<string, number>

export function layout(canvas: Canvas, heights: Heights = {}): Layout {
  const rounds: RoundLayout[] = []
  let y = 0
  let width = 0
  for (const round of canvas.rounds) {
    const top = y
    const title = { x: 0, y, w: 600, h: TITLE_H }
    y += TITLE_H
    let x = 0
    let rowH = 0
    let ask: RoundLayout['ask']
    if (round.ask !== undefined) {
      const h = heights[`ask:${round.id}`] ?? CARD_H
      ask = { x, y, w: STICKY_W, h, item: round.ask }
      x += STICKY_W + GAP
      rowH = Math.max(rowH, h)
    }
    const cardW = round.n === 0 ? BRIEF_CARD_W : CARD_W
    let cy = y
    const cards = round.cards.map((card) => {
      const h = heights[`card:${card.id}`] ?? CARD_H
      const placed = { x, y: cy, w: cardW, h, item: card }
      cy += h + CARD_GAP
      return placed
    })
    if (cards.length) { x += cardW + GAP; rowH = Math.max(rowH, cy - CARD_GAP - y) }
    const frames = round.frames.map((frame) => {
      const pageH = Math.round(FRAME_W * frame.viewport.height / frame.viewport.width)
      const placed = { x, y, w: FRAME_W, h: FRAME_HEAD + pageH, item: frame, body: { x, y: y + FRAME_HEAD, w: FRAME_W, h: pageH } }
      x += FRAME_W + GAP
      rowH = Math.max(rowH, placed.h + LABEL_H)
      return placed
    })
    width = Math.max(width, x - GAP)
    y += rowH
    rounds.push({ round, title, ...(ask ? { ask } : {}), cards, frames, top, bottom: y })
    y += ROUND_GAP
  }
  return { rounds, width: Math.max(width, 0), height: Math.max(y - ROUND_GAP, 0) }
}

export function framesOf(l: Layout) {
  return l.rounds.flatMap((r) => r.frames)
}

/** The frame a point is on, else the nearest one (within `reach`). */
export function frameNear(l: Layout, x: number, y: number, reach = 400) {
  let best: (Placed<Frame> & { body: Rect }) | undefined
  let bestD = reach
  for (const f of framesOf(l)) {
    const dx = Math.max(f.x - x, 0, x - (f.x + f.w))
    const dy = Math.max(f.y - y, 0, y - (f.y + f.h))
    const d = Math.hypot(dx, dy)
    if (d === 0) return f
    if (d < bestD) { bestD = d; best = f }
  }
  return best
}

/** A point in a frame's page, as fractions of it, and back. */
export const toFrame = (body: Rect, x: number, y: number): [number, number] => [(x - body.x) / body.w, (y - body.y) / body.h]
export const toWorld = (body: Rect, fx: number, fy: number): [number, number] => [body.x + fx * body.w, body.y + fy * body.h]

export function bodyOf(l: Layout, frame: string): Rect | undefined {
  return framesOf(l).find((f) => f.item.id === frame)?.body
}

/** Where a mark is anchored in the world: a note's corner, an ellipse's top right, a stroke's first point. */
export function anchorOf(l: Layout, mark: Mark): [number, number] | undefined {
  const body = bodyOf(l, mark.frame)
  if (!body) return undefined
  const s = mark.shape
  if (s.kind === 'note') return toWorld(body, s.x, s.y)
  if (s.kind === 'ellipse') return toWorld(body, s.x + s.w * 0.85, s.y + s.h * 0.15)
  const [first] = s.points
  return first ? toWorld(body, first[0], first[1]) : undefined
}

/**
 * The connectors: from what a round builds on (the frames it names, else the round before's chosen frames, else its
 * last card, or the brief's) down to each of its frames (or its first card, if it has none). Cubic curves, as paths.
 */
export function connectors(canvas: Canvas, l: Layout): string[] {
  const paths: string[] = []
  for (let i = 1; i < l.rounds.length; i++) {
    const before = l.rounds[i - 1]!
    const now = l.rounds[i]!
    const named = (now.round.from ?? []).flatMap((id) => {
      const found = frameOf(canvas, id)
      const placed = found && l.rounds.find((r) => r.round.id === found.round.id)?.frames.find((f) => f.item.id === id)
      return placed ? [placed as Rect] : []
    })
    const chosen = before.frames.filter((f) => f.item.pick === 'chosen')
    const sources: Rect[] = named.length ? named : chosen.length ? chosen : [before.cards.at(-1) ?? before.ask].filter((r): r is NonNullable<typeof r> => Boolean(r))
    const targets: Rect[] = now.frames.length ? now.frames : now.cards.slice(0, 1)
    for (const s of sources) {
      for (const t of targets) {
        const x1 = s.x + s.w / 2
        const y1 = s.y + s.h + (s === before.cards.at(-1) || s === before.ask ? 0 : 30)
        const x2 = t.x + t.w / 2
        const y2 = t.y - 6
        const bend = Math.max(60, (y2 - y1) * 0.5)
        paths.push(`M${x1},${y1} C${x1},${y1 + bend} ${x2},${y2 - bend} ${x2},${y2}`)
      }
    }
  }
  return paths
}
