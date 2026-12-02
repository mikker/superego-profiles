// studio, daemon half: a thread's iteration canvas. The canvas (rounds, the agent's cards, captured frames, the user's
// marks) is kept with the thread (`superego.state`) and published, scoped by the thread, for the pane to draw. The
// agent adds to it (`studio_add`, which captures the frames' pages into snapshots), reads it (`studio_read`) and
// resolves the user's marks (`studio_resolve`); the pane marks frames and sends the marks to the thread, a picture
// with them drawn on attached.
import { mkdir, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  arr, type Json, defineAction, defineDaemonExtension, defineExtension, defineTool, int, lit, num, obj, opt, RpcError, section, str, union,
} from 'superego'
import { captureWithChrome, type Capture } from './capture.ts'
import {
  about, CANVAS, DEFAULT_VIEWPORT, EMPTY, describeMark, frameOf, lastRound, outbox, PANE, payloadBlock, pending, pictureName,
  type Canvas, type Frame, type Mark, type Round, type Scheme, type Shape,
} from './shared.ts'

/** Captures at once, at most. */
const CAPTURES = 3
/** Staged pictures are kept this long before a send takes them. */
const STAGED_MS = 10 * 60_000

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

export default defineDaemonExtension({
  ...about,
  setup(superego) {
    const canvases = superego.state<Canvas>({ publish: { key: CANVAS, empty: EMPTY } })
    const read = async (thread: string): Promise<Canvas> => (await canvases.get(thread)) ?? EMPTY
    const edit = (thread: string, change: (canvas: Canvas) => Canvas) => canvases.update(thread, (c) => change(c ?? EMPTY))

    const snapshots = join(superego.dir, 'snapshots')
    const fileOf = (thread: string, name: string) => join(snapshots, thread, name)
    const capture: Capture = captureWithChrome

    // ── Capturing ──────────────────────────────────────────────────────────────────────────────────────────────────

    let running = 0
    const queue: (() => void)[] = []
    async function slot<T>(work: () => Promise<T>): Promise<T> {
      if (running >= CAPTURES) await new Promise<void>((go) => queue.push(go))
      running++
      try { return await work() } finally { running--; queue.shift()?.() }
    }

    const setFrame = (thread: string, id: string, change: (frame: Frame) => Frame) => edit(thread, (canvas) => ({
      ...canvas, rounds: canvas.rounds.map((r) => ({ ...r, frames: r.frames.map((f) => f.id === id ? change(f) : f) })),
    }))

    /** Capture a frame's page into its snapshot; its error, if it couldn't. */
    async function captureFrame(thread: string, frame: Frame, signal?: AbortSignal): Promise<string | undefined> {
      await setFrame(thread, frame.id, (f) => ({ ...f, capturing: true, error: undefined }))
      const at = Date.now()
      const name = `${frame.id}-${at}.png`
      const out = fileOf(thread, name)
      try {
        await mkdir(join(snapshots, thread), { recursive: true })
        await reachable(frame.url)
        await slot(() => capture({ url: frame.url, viewport: frame.viewport, scheme: frame.scheme, out: `${out}.part.png`, signal: signal ? AbortSignal.any([signal, superego.signal]) : superego.signal }))
        await rename(`${out}.part.png`, out)
        const before = frameOf(await read(thread), frame.id)?.frame.snapshot
        await setFrame(thread, frame.id, (f) => ({ ...f, capturing: false, snapshot: name, captured: at, error: undefined }))
        if (before && before !== name) await rm(fileOf(thread, before), { force: true })
        return undefined
      } catch (error) {
        await rm(`${out}.part.png`, { force: true }).catch(() => {})
        const message = (error as Error).message
        if (!superego.signal.aborted) await setFrame(thread, frame.id, (f) => ({ ...f, capturing: false, error: message }))
        return message
      }
    }

    // ── Adding to the canvas ───────────────────────────────────────────────────────────────────────────────────────

    type FrameSpec = { url: string; label?: string; width?: number; height?: number; scheme?: Scheme }
    type AddSpec = {
      title?: string
      brief?: { ask: string; read?: string }
      round?: { kind: string; card?: string; from?: string[] }
      card?: string
      frames?: FrameSpec[]
      pick?: { frame: string; as: 'chosen' | 'dropped' | 'none' }[]
    }

    /** Add what's asked; the frames made, to capture, and what was done, in words. */
    async function add(thread: string, spec: AddSpec): Promise<{ frames: Frame[]; done: string[] }> {
      const done: string[] = []
      let made: Frame[] = []
      let problem: string | undefined
      await edit(thread, (canvas) => {
        let next = { ...canvas, rounds: [...canvas.rounds] }
        const ids = new Set(next.rounds.flatMap((r) => r.frames.map((f) => f.id)))
        for (const f of spec.round?.from ?? []) if (!ids.has(f)) { problem = `No frame ${f} to build on (frames: ${[...ids].join(', ') || 'none'}).`; return canvas }
        for (const p of spec.pick ?? []) if (!ids.has(p.frame)) { problem = `No frame ${p.frame} to pick.`; return canvas }
        if (spec.title) { next.title = spec.title; done.push(`titled it “${spec.title}”`) }
        if (spec.brief) {
          const old = next.rounds.find((r) => r.n === 0)
          const brief: Round = {
            id: 'brief', n: 0, kind: 'The ask', at: old?.at ?? Date.now(), ask: spec.brief.ask,
            cards: spec.brief.read ? [{ id: 'brief-1', text: spec.brief.read }] : old?.cards ?? [], frames: old?.frames ?? [],
          }
          next.rounds = [brief, ...next.rounds.filter((r) => r.n !== 0)]
          done.push(old ? 'changed the brief' : 'added the brief')
        }
        if (spec.round) {
          const n = lastRound(next) + 1
          next.rounds.push({
            id: `r${n}`, n, kind: spec.round.kind, at: Date.now(), cards: [], frames: [],
            ...(spec.round.from?.length ? { from: spec.round.from } : {}),
          })
          done.push(`added round ${n} (${spec.round.kind})`)
        }
        const card = spec.round?.card ?? spec.card
        const target = next.rounds.at(-1)
        if ((card || spec.frames?.length) && !target) { problem = 'Start with a brief or a round.'; return canvas }
        if (target && card) {
          const i = next.rounds.length - 1
          next.rounds[i] = { ...target, cards: [...target.cards, { id: `${target.id}-${target.cards.length + 1}`, text: card }] }
          done.push(`added a card to ${target.n ? `round ${target.n}` : 'the brief'}`)
        }
        if (target && spec.frames?.length) {
          const i = next.rounds.length - 1
          const round = next.rounds[i]!
          made = spec.frames.map((f, k): Frame => {
            const letter = LETTERS[(round.frames.length + k) % LETTERS.length]!
            return {
              id: `${round.id === 'brief' ? 'b' : round.id}${letter.toLowerCase()}`, letter, label: f.label ?? '', url: f.url,
              viewport: { width: f.width ?? DEFAULT_VIEWPORT.width, height: f.height ?? DEFAULT_VIEWPORT.height },
              scheme: f.scheme ?? 'light', capturing: true,
            }
          })
          next.rounds[i] = { ...round, frames: [...round.frames, ...made] }
          done.push(`added ${made.length} frame${made.length === 1 ? '' : 's'} to ${round.n ? `round ${round.n}` : 'the brief'}: ${made.map((f) => f.id).join(', ')}`)
        }
        if (spec.pick?.length) {
          const picks = new Map(spec.pick.map((p) => [p.frame, p.as]))
          next.rounds = next.rounds.map((r) => ({
            ...r,
            frames: r.frames.map((f) => {
              const as = picks.get(f.id)
              if (!as) return f
              const { pick: _, ...rest } = f
              return as === 'none' ? rest : { ...rest, pick: as }
            }),
          }))
          done.push(spec.pick.map((p) => `${p.frame} ${p.as === 'none' ? 'unpicked' : p.as}`).join(', '))
        }
        return next
      })
      if (problem) throw new Error(problem)
      return { frames: made, done }
    }

    /** Open the thread's canvas beside it, unless it's open already. */
    async function show(thread: string) {
      const info = await superego.threads.get(thread)
      if (info.panes?.some((p) => p.kind === PANE)) return
      await superego.dispatch('pane.open', { thread, kind: PANE }).catch((error: Error) => console.error(`studio: ${error.message}`))
    }

    // ── Sending marks ──────────────────────────────────────────────────────────────────────────────────────────────

    /**
     * The payload of a send under way, by thread: the user's bubble shows the words (and the picture), and the agent is
     * given the payload with them (beforeSend, below), matched by the words.
     */
    const payloads = new Map<string, { text: string; payload: string }>()
    superego.beforeSend(({ thread, text, content }) => {
      const sending = payloads.get(thread.id)
      if (!sending || sending.text !== text) return
      payloads.delete(thread.id)
      return [...content, { type: 'text', text: sending.payload }]
    })

    /** Pictures the pane made for a send, by id: kept apart so the action log doesn't carry them. */
    const staged = new Map<string, { thread: string; data: string; at: number }>()

    async function send(thread: string, picture?: string) {
      const canvas = await read(thread)
      const image = picture ? staged.get(picture) : undefined
      if (picture && (!image || image.thread !== thread)) throw new RpcError('not_found', 'That picture is gone: send again.')
      const box = outbox(canvas, { picture: Boolean(image) })
      if (!box) throw new RpcError('invalid_params', 'Nothing to send: mark a frame first.')
      const round = lastRound(canvas)
      payloads.set(thread, { text: box.text, payload: payloadBlock(box) })
      try {
        await superego.dispatch('thread.send', {
          thread, text: box.text,
          ...(image ? { attachments: [{ name: pictureName(round), mimeType: 'image/png', data: image.data }] } : {}),
        })
      } catch (error) {
        payloads.delete(thread)
        throw error
      }
      if (picture) staged.delete(picture)
      const sent = new Set(box.marks)
      await edit(thread, (c) => ({ ...c, marks: c.marks.map((m) => sent.has(m.id) && m.status === 'pending' ? { ...m, status: 'sent', sentIn: round } : m) }))
      return { sent: box.marks.length }
    }

    // ── The pane's reads and actions ───────────────────────────────────────────────────────────────────────────────

    const thread = str({ minLength: 1 })
    const shape = union([
      obj({ kind: lit('ellipse'), x: num(), y: num(), w: num(), h: num() }),
      obj({ kind: lit('pen'), points: arr(arr(num(), { minItems: 2, maxItems: 2 }), { minItems: 1, maxItems: 2000 }) }),
      obj({ kind: lit('note'), x: num(), y: num() }),
    ])

    superego.method('studio.snapshot', async ({ thread, frame }) => {
      const found = frameOf(await read(thread), frame)
      if (!found?.frame.snapshot) throw new RpcError('not_found', `No snapshot of ${frame} yet.`)
      const data = await readFile(fileOf(thread, found.frame.snapshot)).catch(() => undefined)
      if (!data) throw new RpcError('not_found', `${frame}'s snapshot is gone: capture it again.`)
      return { data: data.toString('base64'), mimeType: 'image/png' }
    }, { params: obj({ thread, frame: str() }) })

    superego.method('studio.outbox', async ({ thread, picture }) => {
      const box = outbox(await read(thread), { picture: picture ?? true })
      return box ?? null
    }, { params: obj({ thread, picture: opt(union([lit(true), lit(false)])) }) })

    // A picture for the next send, from the pane (base64 PNG): kept here, named by the id it answers.
    superego.method('studio.stage', async ({ thread, data }) => {
      const now = Date.now()
      for (const [id, s] of staged) if (now - s.at > STAGED_MS) staged.delete(id)
      const id = `p${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`
      staged.set(id, { thread, data, at: now })
      return { id }
    }, { params: obj({ thread, data: str({ minLength: 1 }) }) })

    superego.action(defineAction({
      id: 'studio.mark', title: 'Mark a frame', expose: ['ui', 'cli'], params: obj({ thread, frame: str(), shape, text: opt(str()) }),
      async run({ thread, frame, shape, text }) {
        let id = ''
        await edit(thread, (canvas) => {
          if (!frameOf(canvas, frame)) throw new RpcError('not_found', `No frame ${frame}.`)
          id = `m${canvas.seq + 1}`
          const mark: Mark = { id, frame, shape: shape as Shape, status: 'pending', at: Date.now(), ...(text?.trim() ? { text: text.trim() } : {}) }
          return { ...canvas, seq: canvas.seq + 1, marks: [...canvas.marks, mark] }
        })
        return { id }
      },
    }))

    superego.action(defineAction({
      id: 'studio.editMark', title: 'Change a mark', expose: ['ui', 'cli'], params: obj({ thread, mark: str(), text: opt(str()), shape: opt(shape) }),
      async run({ thread, mark, text, shape }) {
        await edit(thread, (canvas) => ({
          ...canvas,
          marks: canvas.marks.map((m) => m.id !== mark ? m : {
            ...m, ...(shape ? { shape: shape as Shape } : {}), ...(text !== undefined ? { text: text.trim() } : {}),
          }),
        }))
        return null
      },
    }))

    superego.action(defineAction({
      id: 'studio.unmark', title: 'Remove a mark', expose: ['ui', 'cli'], params: obj({ thread, mark: str() }),
      async run({ thread, mark }) {
        await edit(thread, (canvas) => ({ ...canvas, marks: canvas.marks.filter((m) => m.id !== mark || m.status !== 'pending') }))
        return null
      },
    }))

    superego.action(defineAction({
      id: 'studio.send', title: 'Send marks to the thread', description: "Send the canvas's pending marks to its thread, as one message.", expose: ['ui', 'cli'],
      params: obj({ thread, picture: opt(str({ description: 'a picture studio.stage kept' })) }),
      run: ({ thread, picture }) => send(thread, picture),
    }))

    superego.action(defineAction({
      id: 'studio.recapture', title: 'Capture a frame again', expose: ['ui', 'cli'], params: obj({ thread, frame: str() }),
      async run({ thread, frame }) {
        const found = frameOf(await read(thread), frame)
        if (!found) throw new RpcError('not_found', `No frame ${frame}.`)
        const error = await captureFrame(thread, found.frame)
        if (error) throw new RpcError('failed', error)
        return null
      },
    }))

    superego.action(defineAction({
      id: 'studio.open', title: 'Show the iteration canvas', expose: ['ui', 'cli'], thread: true, params: obj({ thread: opt(str()) }),
      async run({ thread }) {
        if (!thread) throw new RpcError('invalid_params', 'Say which thread (--thread).')
        await show(thread)
        return null
      },
    }))

    // ── The agent ──────────────────────────────────────────────────────────────────────────────────────────────────

    const threadOf = (api: { conversationId: number }) => superego.threads.of(api.conversationId as never)!
    const text = (value: string, details?: Json) => ({ output: [{ type: 'text' as const, text: value }], ...(details ? { details } : {}) })

    superego.agent(defineExtension({
      name: 'studio',
      tools: [
        defineTool({
          name: 'studio_add',
          description: "Add to this thread's iteration canvas (the Studio pane, opened if it isn't): the brief, a new round, the agent's card, frames, and which frames go on. Frames are web pages (a dev server's URL with a variant in it, say), each captured now into a snapshot at its viewport; it answers once they're captured, with each frame's id (r2a: round 2's A). Without `round`, a card and frames go on the latest round.",
          parameters: obj({
            title: opt(str({ description: 'what the canvas is about, a word or two: "deck-proofs"' })),
            brief: opt(obj({
              ask: str({ description: "the user's ask, in their words, short: it's drawn as a sticky note" }),
              read: opt(str({ description: 'your read of it, Markdown: "**My read:** …" and what you will try' })),
            })),
            round: opt(obj({
              kind: str({ description: 'what the round does, a few words: "Directions", "Merge A and B", "In a lane", "Answering marks"' }),
              card: opt(str({ description: 'your card for it, Markdown: "**My read:** …", "**Questions**" and a list, "**Done:** …"' })),
              from: opt(arr(str(), { description: "the frames it builds on, by id; default: the round before's chosen frames" })),
            })),
            card: opt(str({ description: 'a card for the latest round, Markdown, when not starting one' })),
            frames: opt(arr(obj({
              url: str({ description: 'the page: http://localhost:5173/deck?v=r1a' }),
              label: opt(str({ description: 'what this direction is, a few words: "Dense rows"' })),
              width: opt(int({ minimum: 200, maximum: 3000, description: 'viewport width (1280)' })),
              height: opt(int({ minimum: 200, maximum: 3000, description: 'viewport height (800)' })),
              scheme: opt(union([lit('light'), lit('dark')])),
            }), { maxItems: 8 })),
            pick: opt(arr(obj({
              frame: str({ description: 'a frame id' }),
              as: union([lit('chosen'), lit('dropped'), lit('none')], { description: 'chosen: carried on; dropped: let go; none: neither' }),
            }))),
          }),
          async execute(args, api, context) {
            const id = threadOf(api)
            const { frames, done } = await add(id, args)
            void show(id)
            if (frames.length) api.output(`capturing ${frames.map((f) => f.url).join(', ')}…\n`)
            const errors = await Promise.all(frames.map((f) => captureFrame(id, f, context?.abortSignal)))
            const failed = frames.map((f, i) => errors[i] ? `${f.id} (${f.url}): ${errors[i]}` : undefined).filter(Boolean)
            const lines = [
              done.length ? `Done: ${done.join('; ')}.` : 'Nothing to add.',
              ...(frames.length ? [`Captured ${frames.length - failed.length} of ${frames.length}.`] : []),
              ...(failed.length ? ['Not captured:', ...failed.map((f) => `- ${f}`)] : []),
            ]
            return text(lines.join('\n'), { frames: frames.map((f) => f.id), failed: failed.length })
          },
        }),
        defineTool({
          name: 'studio_resolve',
          description: "Resolve one of the user's marks on the canvas, with a short note shown under it: \"Round 5 takes this on.\", \"Kept as is: …\". Resolve each mark they sent once you've answered it.",
          parameters: obj({
            mark: str({ description: 'its id: m3' }),
            note: str({ description: 'a line, what became of it' }),
          }),
          async execute({ mark, note }, api) {
            const id = threadOf(api)
            let found: Mark | undefined
            await edit(id, (canvas) => {
              found = canvas.marks.find((m) => m.id === mark)
              if (!found) return canvas
              return { ...canvas, marks: canvas.marks.map((m) => m.id === mark ? { ...m, status: 'resolved', note: note.trim() } : m) }
            })
            if (!found) throw new Error(`No mark ${mark}. studio_read lists them.`)
            return text(`Resolved ${mark}.`)
          },
        }),
        defineTool({
          name: 'studio_read',
          description: "This thread's iteration canvas as it stands: each round, its cards and frames (id, label, URL, snapshot or why not), and the user's marks (id, where, what they say, sent or resolved).",
          parameters: obj({}),
          async execute(_args, api) {
            return text(describeCanvas(await read(threadOf(api))))
          },
        }),
      ],
      sections: [section('studio', () => [
        'Studio is an iteration canvas beside the thread (pane kind "studio"): the brief, then rounds of directions, each a card of yours and frames, live pages captured into snapshots. The user marks frames and sends the marks to you as one message.',
        'When you explore visual directions on a running page (a dev server), put each round on it with studio_add: a brief first, then a round with your card ("**My read:** …", questions) and a frame per direction, each its own URL. Answer sent marks in a new round, and studio_resolve each mark.',
      ].join(' '))],
    }))

    return () => { staged.clear() }
  },
})

/** The canvas in words, for the agent. */
export function describeCanvas(canvas: Canvas): string {
  if (!canvas.rounds.length) return 'The canvas is empty. Start it with studio_add: a brief, then a round with frames.'
  const out: string[] = [`Canvas: ${canvas.title || '(untitled)'}`]
  for (const round of canvas.rounds) {
    out.push('', round.n ? `Round ${round.n}: ${round.kind}` : 'Brief')
    if (round.ask) out.push(`Ask: ${round.ask}`)
    if (round.from?.length) out.push(`Builds on: ${round.from.join(', ')}`)
    for (const card of round.cards) out.push(`Card: ${card.text.replace(/\n+/g, ' / ')}`)
    for (const f of round.frames) {
      const state = f.capturing ? 'capturing' : f.error ? `not captured: ${f.error}` : f.snapshot ? 'snapshot' : 'no snapshot'
      out.push(`- ${f.id} ${f.letter} ${JSON.stringify(f.label)} ${f.url} ${f.viewport.width}x${f.viewport.height} ${f.scheme}, ${state}${f.pick ? `, ${f.pick}` : ''}`)
    }
  }
  if (canvas.marks.length) {
    out.push('', 'Marks:')
    for (const m of canvas.marks) out.push(`- ${m.id} [${m.status}] ${describeMark(canvas, m)}${m.note ? ` → ${m.note}` : ''}`)
  }
  const waiting = pending(canvas).length
  if (waiting) out.push('', `${waiting} not sent yet.`)
  return out.join('\n')
}

/** Throws when nothing answers at an http(s) address, as Chrome would capture its error page instead. */
async function reachable(url: string) {
  if (!/^https?:/i.test(url)) return
  try {
    await fetch(url, { method: 'GET', signal: AbortSignal.timeout(10_000), redirect: 'follow' }).then((r) => r.body?.cancel())
  } catch (error) {
    const refused = (e: unknown): boolean => {
      const x = e as { code?: string; cause?: unknown; errors?: unknown[] } | undefined
      return Boolean(x && (x.code === 'ECONNREFUSED' || refused(x.cause) || x.errors?.some(refused)))
    }
    throw new Error(refused(error) ? `Nothing answers at ${url}: is its server running?` : `Couldn't reach ${url}: ${(error as Error).message}`)
  }
}

