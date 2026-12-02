// @vitest-environment happy-dom
// studio's pane over a real daemon: the canvas the agent made, drawn (rounds, cards, frames, marks), and Send to thread
// previewing what the agent reads and sending it. A stand-in browser captures (STUDIO_CHROME), as in studio.test.ts.
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { callTool, mountUi, say, testDaemon, type TestDaemon, type TestWindow } from 'superego/testing'
import ui from './ui.tsx'
import { CANVAS, type Canvas } from './shared.ts'

const profile = new URL('..', import.meta.url).pathname
const fixture = new URL('./test/page.png', import.meta.url).pathname

let daemon: TestDaemon | undefined
let window: TestWindow | undefined
let server: Server
let base = ''
let scratch = ''
const saved = process.env.STUDIO_CHROME

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'studio-ui-'))
  const fake = join(scratch, 'chrome')
  await writeFile(fake, `#!/bin/sh\nfor a; do case "$a" in --screenshot=*) cp "${fixture}" "\${a#--screenshot=}";; esac; done\n`)
  await chmod(fake, 0o755)
  process.env.STUDIO_CHROME = fake
  server = createServer((_req, res) => { res.writeHead(200); res.end('ok') })
  await new Promise<void>((go) => server.listen(0, '127.0.0.1', go))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
afterAll(async () => {
  if (saved === undefined) delete process.env.STUDIO_CHROME
  else process.env.STUDIO_CHROME = saved
  await new Promise((done) => server.close(done))
  await rm(scratch, { recursive: true, force: true })
})
afterEach(async () => {
  await window?.unmount()
  await daemon?.close()
  window = daemon = undefined
})

it('draws the canvas, and sends the marks with a preview of what the agent reads', async () => {
  daemon = await testDaemon({
    profile,
    model: [
      callTool('studio_add', {
        title: 'deck-proofs',
        brief: { ask: 'The proof cards are heavy.', read: '**My read:** scanning beats reading here.' },
        round: { kind: 'Directions', card: '**Questions**\n\n1. Is the picture the proof?' },
        frames: [{ url: `${base}/deck?v=r1a`, label: 'Dense rows' }, { url: `${base}/deck?v=r1b`, label: 'Picture first' }],
      }),
      say('Two directions.'),
      say('Got the marks.'),
    ],
  })
  const thread = await daemon.thread('Lighter proof cards')
  const canvas = await daemon.watch<Canvas>(CANVAS, { scope: thread.id })
  await canvas.until((c) => c.rounds[1]?.frames.every((f) => f.snapshot) ?? false)
  await daemon.dispatch('studio.mark', { thread: thread.id, frame: 'r1a', shape: { kind: 'note', x: 0.84, y: 0.19 }, text: 'Should this say Mark done?' })
  await daemon.dispatch('studio.mark', { thread: thread.id, frame: 'r1b', shape: { kind: 'ellipse', x: 0.1, y: 0.1, w: 0.4, h: 0.3 } })

  window = await mountUi({ machines: [daemon], profile: { ref: thread.profile!, extensions: [ui] }, select: { thread: thread.id }, window: true })
  const page = window.window!
  await window.until(() => page.text().includes('2 to send') && Boolean(page.find('.studio-frame img')))
  const text = page.text()
  for (const words of ['deck-proofs', 'Brief', 'The ask', 'The proof cards are heavy.', 'My read:', 'Round 1', 'Directions',
    'Is the picture the proof?', 'Dense rows', 'Picture first', 'Should this say Mark done?']) expect(text).toContain(words)
  expect(page.find('.studio-frame__url')?.textContent).toBe(`${base.replace('http://', '')}/deck?v=r1a`)
  expect(page.find('.studio__ink ellipse')).toBeTruthy()
  expect(page.find('.studio__links path')).toBeTruthy()

  await page.click('Send to thread')
  await window.until(() => page.text().includes('2 new marks on deck-proofs, round 1:'))
  expect(page.text()).toContain('1. On “Dense rows” (round 1), 84% across and 19% down: “Should this say Mark done?”')
  // The dialog's Send (the composer has one too).
  await page.click('.studio-send__foot button')
  await canvas.until((c) => c.marks.every((m) => m.status === 'sent'))
  await daemon.idle(thread)
  expect(await daemon.transcript(thread)).toContain('2 new marks on deck-proofs, round 1:')
  await window.until(() => page.text().includes('Nothing to send'))
  // The message: its words in the bubble, the payload a chip under it (the agent has it whole).
  await window.until(() => page.text().includes('Payload: 2 marks'))
  expect(page.text()).not.toContain('studio-payload')
})
