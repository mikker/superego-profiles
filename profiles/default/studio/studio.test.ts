// studio, tested as it runs: the words a send says on their own, then a real daemon with this profile, a stand-in
// browser (STUDIO_CHROME: a script that writes a fixed PNG where it's asked to) and a page served here, the agent
// building the canvas, the pane's marks sent to the thread with a picture, and the agent answering them.
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { callTool, callTools, say, testDaemon, type TestDaemon } from 'superego/testing'
import { describeCanvas } from './daemon.ts'
import { CANVAS, EMPTY, describeMark, outbox, payloadBlock, type Canvas, type Mark } from './shared.ts'

const profile = new URL('..', import.meta.url).pathname
const fixture = new URL('./test/page.png', import.meta.url).pathname

let daemon: TestDaemon | undefined
let server: Server
let base = ''
let scratch = ''
const saved = process.env.STUDIO_CHROME

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'studio-test-'))
  // A browser that "captures" by copying the fixture to --screenshot=…, and records what it was asked.
  const fake = join(scratch, 'chrome')
  await writeFile(fake, `#!/bin/sh\nfor a; do case "$a" in --screenshot=*) cp "${fixture}" "\${a#--screenshot=}";; esac; done\necho "$@" >> "${scratch}/asked"\n`)
  await chmod(fake, 0o755)
  process.env.STUDIO_CHROME = fake
  server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<h1>${req.url}</h1>`) })
  await new Promise<void>((go) => server.listen(0, '127.0.0.1', go))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterAll(async () => {
  if (saved === undefined) delete process.env.STUDIO_CHROME
  else process.env.STUDIO_CHROME = saved
  await new Promise((done) => server.close(done))
  await rm(scratch, { recursive: true, force: true })
})
afterEach(async () => { await daemon?.close(); daemon = undefined })

const frame = (id: string, label: string) => ({ id, letter: id.at(-1)!.toUpperCase(), label, url: `http://localhost:5173/deck?v=${id}`, viewport: { width: 1280, height: 800 }, scheme: 'light' as const })
const CANVAS_4: Canvas = {
  title: 'deck-proofs', seq: 3,
  rounds: [
    { id: 'brief', n: 0, kind: 'The ask', at: 0, ask: 'Cards are heavy.', cards: [], frames: [] },
    { id: 'r4', n: 4, kind: 'In a lane', at: 0, cards: [], frames: [frame('r4a', 'Proof rows, in the lane')] },
  ],
  marks: [],
}
const mark = (id: string, shape: Mark['shape'], text?: string, status: Mark['status'] = 'pending'): Mark => ({ id, frame: 'r4a', shape, status, at: 0, ...(text ? { text } : {}) })

describe('what a send says', () => {
  it('places each mark on its frame, in words', () => {
    expect(describeMark(CANVAS_4, mark('m1', { kind: 'note', x: 0.84, y: 0.19 }, 'Should this say Mark done?')))
      .toBe('On “Proof rows, in the lane” (round 4), 84% across and 19% down: “Should this say Mark done?”')
    expect(describeMark(CANVAS_4, mark('m2', { kind: 'note', x: 1.3, y: 0.5 }, 'Love this. Try it in dark too.')))
      .toBe('Note near “Proof rows, in the lane” (round 4): “Love this. Try it in dark too.”')
    expect(describeMark(CANVAS_4, mark('m3', { kind: 'ellipse', x: 0.1, y: 0.2, w: 0.5, h: 0.3 })))
      .toBe('Circled on “Proof rows, in the lane” (round 4), 10%–60% across and 20%–50% down')
    expect(describeMark(CANVAS_4, mark('m4', { kind: 'pen', points: [[0.2, 0.2], [0.4, 0.6]] })))
      .toBe('Drew on “Proof rows, in the lane” (round 4), around 30% across and 40% down')
  })

  it('says the pending marks, the picture and how to answer, with the payload', () => {
    const canvas = { ...CANVAS_4, marks: [
      mark('m1', { kind: 'note', x: 0.84, y: 0.19 }, 'Should this say Mark done?'),
      mark('m2', { kind: 'note', x: 1.3, y: 0.5 }, 'Love this. Try it in dark too.'),
      mark('m0', { kind: 'note', x: 0.5, y: 0.5 }, 'Old', 'sent'),
    ] }
    const box = outbox(canvas, { picture: true })!
    expect(box.marks).toEqual(['m1', 'm2'])
    expect(box.text).toBe([
      '2 new marks on deck-proofs, round 4:',
      '',
      '1. On “Proof rows, in the lane” (round 4), 84% across and 19% down: “Should this say Mark done?”',
      '2. Note near “Proof rows, in the lane” (round 4): “Love this. Try it in dark too.”',
      '',
      "Each marked frame's URL and viewport are in the payload, so you can open it live.",
      'Attached: marks-round-4.png: each marked frame with its marks drawn on.',
      'Answer in a new round with studio_add, and resolve each mark with studio_resolve.',
    ].join('\n'))
    expect(box.payload.marks[0]).toMatchObject({
      id: 'm1', kind: 'note', at: { x: 0.84, y: 0.19 }, text: 'Should this say Mark done?',
      on: { id: 'r4a', name: 'Proof rows, in the lane', round: 4, source: { url: 'http://localhost:5173/deck?v=r4a', viewport: '1280x800', scheme: 'light' } },
    })
    expect(payloadBlock(box)).toContain('```json studio-payload\n{\n  "canvas": "deck-proofs"')
    expect(outbox(canvas, { picture: false })!.text).not.toContain('Attached')
    expect(outbox(EMPTY, { picture: true })).toBeUndefined()
  })
})

describe('the canvas, in a daemon', () => {
  it('the agent adds a brief and a round, its frames captured; the pane marks one and sends it; the agent answers', async () => {
    daemon = await testDaemon({
      profile,
      model: [
        callTool('studio_add', {
          title: 'deck-proofs',
          brief: { ask: 'The cards are heavy. I want to see 20 at once.', read: '**My read:** scanning beats reading.' },
          round: { kind: 'Directions', card: '**My read:** the picture is what makes a proof believable.' },
          frames: [{ url: `${base}/deck?v=r1a`, label: 'Dense rows' }, { url: `${base}/deck?v=r1b`, label: 'Picture first', width: 800, height: 600, scheme: 'dark' }],
        }),
        say('Two directions on the canvas.'),
        // The marks come: a new round, and each mark resolved.
        callTools(
          { name: 'studio_add', args: { round: { kind: 'Answering marks', card: '**Done:** smaller picture.' }, frames: [{ url: `${base}/deck?v=r2a`, label: 'Smaller picture' }], pick: [{ frame: 'r1b', as: 'chosen' }, { frame: 'r1a', as: 'dropped' }] } },
          { name: 'studio_resolve', args: { mark: 'm1', note: 'Round 2 takes this on.' } },
          { name: 'studio_resolve', args: { mark: 'm2', note: 'Kept.' } },
        ),
        callTool('studio_read', {}),
        say('Round 2 is up.'),
      ],
    })
    const thread = await daemon.thread('Make the deck lighter')
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => c.rounds.length === 2 && c.rounds[1]!.frames.every((f) => f.snapshot))
    const [brief, r1] = canvas.value!.rounds
    expect(canvas.value!.title).toBe('deck-proofs')
    expect(brief).toMatchObject({ id: 'brief', n: 0, ask: 'The cards are heavy. I want to see 20 at once.', cards: [{ text: '**My read:** scanning beats reading.' }] })
    expect(r1).toMatchObject({ id: 'r1', n: 1, kind: 'Directions', cards: [{ text: '**My read:** the picture is what makes a proof believable.' }] })
    expect(r1!.frames.map((f) => [f.id, f.letter, f.label, f.viewport, f.scheme, f.capturing])).toEqual([
      ['r1a', 'A', 'Dense rows', { width: 1280, height: 800 }, 'light', false],
      ['r1b', 'B', 'Picture first', { width: 800, height: 600 }, 'dark', false],
    ])
    expect((await daemon.toolCalls(thread))[0]!.result).toMatchObject({ isError: false, text: expect.stringContaining('Captured 2 of 2.') })
    // Asked at each frame's viewport, dark where it's dark.
    const { readFile } = await import('node:fs/promises')
    const asked = await readFile(join(scratch, 'asked'), 'utf8')
    expect(asked).toContain('--window-size=800,600')
    expect(asked).toMatch(/--force-dark-mode.*deck\?v=r1b/)

    // The pane reads a snapshot.
    const shot = await daemon.call<{ data: string; mimeType: string }>('studio.snapshot', { thread: thread.id, frame: 'r1a' })
    expect(Buffer.from(shot.data, 'base64').subarray(1, 4).toString()).toBe('PNG')

    // The user marks r1a twice, removes one, and sends the rest with a picture.
    const m1 = await daemon.dispatch<{ id: string }>('studio.mark', { thread: thread.id, frame: 'r1a', shape: { kind: 'note', x: 0.84, y: 0.19 }, text: 'Should this say Mark done?' })
    const m2 = await daemon.dispatch<{ id: string }>('studio.mark', { thread: thread.id, frame: 'r1a', shape: { kind: 'ellipse', x: 0.1, y: 0.2, w: 0.5, h: 0.3 } })
    const m3 = await daemon.dispatch<{ id: string }>('studio.mark', { thread: thread.id, frame: 'r1b', shape: { kind: 'pen', points: [[0.1, 0.1], [0.2, 0.3]] } })
    expect([m1.id, m2.id, m3.id]).toEqual(['m1', 'm2', 'm3'])
    await daemon.dispatch('studio.unmark', { thread: thread.id, mark: 'm3' })
    await daemon.dispatch('studio.editMark', { thread: thread.id, mark: 'm2', text: 'This row is the one.' })

    const preview = await daemon.call<{ text: string; marks: string[] }>('studio.outbox', { thread: thread.id })
    expect(preview.marks).toEqual(['m1', 'm2'])
    expect(preview.text).toContain('2 new marks on deck-proofs, round 1:')
    expect(preview.text).toContain('2. Circled on “Dense rows” (round 1), 10%–60% across and 20%–50% down: “This row is the one.”')

    const { id: picture } = await daemon.call<{ id: string }>('studio.stage', { thread: thread.id, data: shot.data })
    expect(await daemon.dispatch('studio.send', { thread: thread.id, picture })).toEqual({ sent: 2 })
    await daemon.until(async () => (await daemon!.info(thread)).status.state !== 'working' && (await daemon!.toolCalls(thread)).length >= 5)
    await daemon.idle(thread)

    // One message, the words and the payload, with the picture.
    const transcript = await daemon.transcript(thread)
    expect(transcript).toContain('2 new marks on deck-proofs, round 1:')
    expect(transcript).toContain('studio-payload')
    expect(transcript).toMatch(/"type":\s*"image"/)

    // The agent's answer: round 2 built on the chosen frame, the marks resolved.
    await canvas.until((c) => c.marks.every((m) => m.status === 'resolved') && c.rounds.length === 3)
    const after = canvas.value!
    expect(after.rounds[1]!.frames.map((f) => f.pick)).toEqual(['dropped', 'chosen'])
    expect(after.rounds[2]).toMatchObject({ n: 2, kind: 'Answering marks', frames: [{ id: 'r2a', label: 'Smaller picture' }] })
    expect(after.marks.map((m) => [m.id, m.status, m.sentIn, m.note])).toEqual([['m1', 'resolved', 1, 'Round 2 takes this on.'], ['m2', 'resolved', 1, 'Kept.']])
    const read = (await daemon.toolCalls(thread)).find((c) => c.name === 'studio_read')!
    expect(read.result?.text).toContain('Round 2: Answering marks')
    expect(read.result?.text).toContain('- m1 [resolved] On “Dense rows” (round 1), 84% across and 19% down: “Should this say Mark done?” → Round 2 takes this on.')

    // Nothing left to send.
    expect(await daemon.call('studio.outbox', { thread: thread.id })).toBeNull()
    await expect(daemon.dispatch('studio.send', { thread: thread.id })).rejects.toThrow(/Nothing to send/)
  })

  it("says why a frame wasn't captured, and builds only on frames there are", async () => {
    // A port nothing listens on.
    const closed = createServer()
    await new Promise<void>((go) => closed.listen(0, '127.0.0.1', go))
    const gone = `http://127.0.0.1:${(closed.address() as { port: number }).port}/nothing`
    await new Promise((done) => closed.close(done))
    daemon = await testDaemon({
      profile,
      model: [
        callTool('studio_add', { brief: { ask: 'Try it' }, round: { kind: 'Directions' }, frames: [{ url: gone, label: 'Gone' }] }),
        callTool('studio_add', { round: { kind: 'Next', from: ['r9z'] } }),
        say('Hm.'),
      ],
    })
    const thread = await daemon.thread('Go')
    const [added, refused] = await daemon.toolCalls(thread)
    expect(added!.result?.text).toContain('Captured 0 of 1.')
    expect(added!.result?.text).toContain(`Nothing answers at ${gone}`)
    expect(refused!.result).toMatchObject({ isError: true, text: expect.stringContaining('No frame r9z to build on') })
    const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
    await canvas.until((c) => c.rounds.length === 2)
    expect(canvas.value!.rounds[1]!.frames[0]).toMatchObject({ capturing: false, error: expect.stringContaining('Nothing answers') })
    expect(describeCanvas(canvas.value!)).toContain(`r1a A "Gone" ${gone} 1280x800 light, not captured: Nothing answers`)
  })
})
