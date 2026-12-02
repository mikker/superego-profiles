// The picture a send attaches: each marked frame's snapshot, its marks drawn on and numbered as the message lists
// them, one under another, with the frame's name over it. Drawn in the window (the daemon has no canvas); where it
// can't draw (no 2D canvas), there's no picture and the message says so.
import { frameName, frameOf, type Canvas, type Mark } from './shared.ts'

export const ORANGE = '#e5873a'
const STICKY = '#fbe38e'
const INK = '#2b2620'

export function canCompose(): boolean {
  try { return typeof document !== 'undefined' && Boolean(document.createElement('canvas').getContext('2d')) } catch { return false }
}

const loadImage = (src: string) => new Promise<HTMLImageElement>((done, fail) => {
  const image = new Image()
  image.onload = () => done(image)
  image.onerror = () => fail(new Error('A snapshot could not be read.'))
  image.src = src
})

/** Base64 PNG of the marked frames, or undefined when there's nothing to draw or no way to. */
export async function compose(canvas: Canvas, marks: Mark[], snapshot: (frame: string) => Promise<string>): Promise<string | undefined> {
  if (!marks.length || !canCompose()) return undefined
  const order = new Map(marks.map((m, i) => [m.id, i + 1]))
  const frames = [...new Set(marks.map((m) => m.frame))].flatMap((id) => {
    const found = frameOf(canvas, id)
    return found?.frame.snapshot ? [found] : []
  })
  if (!frames.length) return undefined
  const pieces = await Promise.all(frames.map(async ({ round, frame }) => {
    const image = await loadImage(await snapshot(frame.id))
    const mine = marks.filter((m) => m.frame === frame.id)
    // Room for notes beside the page.
    const xs = mine.flatMap((m) => m.shape.kind === 'note' ? [m.shape.x, m.shape.x + 0.3] : m.shape.kind === 'ellipse' ? [m.shape.x, m.shape.x + m.shape.w] : m.shape.points.map((p) => p[0]))
    const left = Math.max(0, -Math.min(0, ...xs)) * image.width
    const right = Math.max(0, Math.max(1, ...xs) - 1) * image.width
    return { round, frame, image, mine, left, right }
  }))
  const HEAD = 56
  const PAD = 24
  const width = Math.ceil(Math.max(...pieces.map((p) => p.image.width + p.left + p.right)) + PAD * 2)
  const height = Math.ceil(pieces.reduce((h, p) => h + HEAD + p.image.height + PAD, PAD))
  const el = document.createElement('canvas')
  el.width = width
  el.height = height
  const g = el.getContext('2d')!
  g.fillStyle = '#f7f2e8'
  g.fillRect(0, 0, width, height)
  let y = PAD
  for (const p of pieces) {
    g.fillStyle = INK
    g.font = '600 22px -apple-system, system-ui, sans-serif'
    g.textBaseline = 'middle'
    g.fillText(`${p.frame.letter}  ${frameName(p.round, p.frame)}  ·  round ${p.round.n}  ·  ${p.frame.url}`, PAD, y + HEAD / 2 - 4)
    y += HEAD
    const ox = PAD + p.left
    g.drawImage(p.image, ox, y)
    g.strokeStyle = 'rgba(0,0,0,0.15)'
    g.lineWidth = 1
    g.strokeRect(ox + 0.5, y + 0.5, p.image.width - 1, p.image.height - 1)
    const W = p.image.width
    const H = p.image.height
    const at = (fx: number, fy: number): [number, number] => [ox + fx * W, y + fy * H]
    for (const m of p.mine) drawMark(g, m, at, W, order.get(m.id)!)
    y += p.image.height + PAD
  }
  return el.toDataURL('image/png').replace(/^data:image\/png;base64,/, '')
}

function drawMark(g: CanvasRenderingContext2D, m: Mark, at: (x: number, y: number) => [number, number], W: number, n: number) {
  const s = m.shape
  const stroke = Math.max(3, W / 300)
  g.strokeStyle = ORANGE
  g.lineWidth = stroke
  g.lineCap = 'round'
  g.lineJoin = 'round'
  let badge: [number, number]
  if (s.kind === 'ellipse') {
    const [x, y] = at(s.x, s.y)
    const [x2, y2] = at(s.x + s.w, s.y + s.h)
    g.beginPath()
    g.ellipse((x + x2) / 2, (y + y2) / 2, Math.abs(x2 - x) / 2, Math.abs(y2 - y) / 2, 0, 0, Math.PI * 2)
    g.stroke()
    badge = at(s.x + s.w * 0.85, s.y + s.h * 0.15)
  } else if (s.kind === 'pen') {
    g.beginPath()
    s.points.forEach(([px, py], i) => { const [x, y] = at(px, py); if (i) g.lineTo(x, y); else g.moveTo(x, y) })
    g.stroke()
    badge = at(s.points[0]![0], s.points[0]![1])
  } else {
    const [x, y] = at(s.x, s.y)
    const w = Math.max(220, W * 0.22)
    const lines = wrap(g, m.text ?? '', w - 28)
    const h = 24 + lines.length * 26
    g.fillStyle = STICKY
    g.shadowColor = 'rgba(0,0,0,0.18)'
    g.shadowBlur = 8
    g.fillRect(x, y, w, h)
    g.shadowBlur = 0
    g.fillStyle = INK
    g.font = '20px -apple-system, system-ui, sans-serif'
    g.textBaseline = 'top'
    lines.forEach((line, i) => g.fillText(line, x + 14, y + 12 + i * 26))
    badge = [x, y]
  }
  // The number the message gives it.
  const [bx, by] = badge
  g.fillStyle = ORANGE
  g.beginPath()
  g.arc(bx, by, 15, 0, Math.PI * 2)
  g.fill()
  g.fillStyle = '#fff'
  g.font = '700 17px -apple-system, system-ui, sans-serif'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(String(n), bx, by + 1)
  g.textAlign = 'start'
}

function wrap(g: CanvasRenderingContext2D, text: string, width: number): string[] {
  g.font = '20px -apple-system, system-ui, sans-serif'
  const out: string[] = []
  for (const para of text.split('\n')) {
    let line = ''
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word
      if (line && g.measureText(next).width > width) { out.push(line); line = word } else line = next
    }
    out.push(line)
  }
  return out.length ? out : ['']
}

