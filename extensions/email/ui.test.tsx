// @vitest-environment happy-dom
// The pane as the window draws it, over the daemon half and a fake Fastmail: setup, the list, a message in its
// sandboxed frame, triage, the card that asks before the agent sends, and the pane opening in the email profile's threads.
import { afterEach, expect, it } from 'vitest'
import { callTool, daemonMachine, mountUi, say, testDaemon, testThread, type TestDaemon, type TestWindow } from 'superego/testing'
import ui from './ui.tsx'
import email from './daemon.ts'
import { startFakeJmap, TOKEN, type FakeJmap } from './fake-jmap.ts'
import { PENDING, STATE, type EmailState, type PendingSend } from './shared.ts'

/** The email profile, as profiles/email has it: what `profile: 'email'` threads run. */
const profile = { 'profile.ts': `import { defineProfile } from 'superego'\nexport default defineProfile({ load: ['email'] })\n` }
let daemon: TestDaemon | undefined
let server: FakeJmap | undefined
let shown: TestWindow | undefined
afterEach(async () => { await shown?.unmount(); await daemon?.close(); await server?.close(); shown = daemon = server = undefined })

async function start(model: NonNullable<Parameters<typeof testDaemon>[0]>['model'] = [say('ok')], token = true) {
  server = await startFakeJmap()
  daemon = await testDaemon({ extensions: [email], profile, profileName: 'email', model })
  const thread = await daemon.thread()
  await daemon.reload()
  await daemon.dispatch('settings.set', { key: 'email.sessionUrl', value: server.url })
  if (token) {
    await daemon.setSecret('email.token', TOKEN)
    await (await daemon.watch<EmailState>(STATE)).until((s) => s?.state === 'ready', 'connected')
  }
  shown = await mountUi({ machines: [daemonMachine(daemon)], extensions: [ui] })
  return thread
}

it('asks for the token where to set it', async () => {
  const thread = await start(undefined, false)
  const pane = await shown!.render({ pane: { kind: 'email' }, thread: thread.id })
  await shown!.until(() => pane.text().includes('Settings → Email'), 'the setup note')
})

it('lists the inbox, shows a message in a sandboxed frame, and marks it read', async () => {
  const thread = await start()
  const pane = await shown!.render({ pane: { kind: 'email' }, thread: thread.id })
  await shown!.until(() => pane.text().includes('The Weekly Digest'), 'the inbox')
  expect(pane.text()).toContain('Re: Lunch on Friday?')
  expect(pane.text()).not.toContain('Ignored thing')
  expect(pane.text()).toContain('1 ignored (flagged) thread')
  // Triage starts at the oldest thread.
  await shown!.until(() => Boolean(pane.find('iframe.em-frame')), 'a message')
  expect(pane.find('.em-subject')?.textContent).toBe('You won a prize')
  await pane.click('The Weekly Digest')
  await shown!.until(() => pane.find('.em-subject')?.textContent === 'The Weekly Digest', 'the digest')
  const frame = pane.find('iframe.em-frame') as HTMLIFrameElement
  expect(frame.getAttribute('sandbox')).toBe('allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-modals')
  const doc = frame.getAttribute('srcdoc')!
  expect(doc).toContain("script-src 'none'")
  expect(doc).toContain('snailblaze-designed')
  expect(doc).not.toContain('<script>')
  expect(doc).toContain('src="data:image/png;base64,')
  expect(pane.text()).toContain('This message contains remote content.')
  expect(pane.text()).toContain('invoice.pdf')
  await shown!.until(() => server!.emails.find((e) => e.id === 'm3')!.keywords.$seen === true, 'marked read')
})

it('archives the thread shown with its button, moves on, and undoes', async () => {
  const thread = await start()
  const pane = await shown!.render({ pane: { kind: 'email' }, thread: thread.id })
  await shown!.until(() => pane.find('.em-subject')?.textContent === 'You won a prize', 'the oldest thread')
  await pane.click('.em-toolbar [aria-label="Archive"]')
  await shown!.until(() => server!.emails.find((e) => e.id === 'm5')!.mailboxIds['mb-archive'] === true, 'archived')
  await shown!.until(() => pane.find('.em-subject')?.textContent === 'Re: Lunch on Friday?', 'the next one')
  await shown!.until(() => pane.text().includes('archived 1 message'), 'the status')
  await shown!.until(() => Boolean(pane.find('.em-toolbar [aria-label="Undo archive"]')), 'the undo button')
  await pane.click('.em-toolbar [aria-label="Undo archive"]')
  await shown!.until(() => server!.emails.find((e) => e.id === 'm5')!.mailboxIds['mb-inbox'] === true, 'back in the inbox')
})

it('triages from the keyboard: a archives, u undoes, k moves to the next thread', async () => {
  const thread = await start()
  const pane = await shown!.render({ pane: { kind: 'email' }, thread: thread.id })
  await shown!.until(() => pane.find('.em-subject')?.textContent === 'You won a prize', 'the oldest thread')
  const press = (key: string) => pane.find('.em')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  press('k')
  await shown!.until(() => pane.find('.em-subject')?.textContent === 'Re: Lunch on Friday?', 'the next thread')
  expect(document.activeElement).toBe(pane.find('.em'))
  press('a')
  await shown!.until(() => server!.emails.find((e) => e.id === 'm1')!.mailboxIds['mb-archive'] === true, 'archived')
  await shown!.until(() => pane.find('.em-subject')?.textContent === 'The Weekly Digest', 'up to the next newer thread')
  await shown!.until(() => pane.text().includes('archived 2 messages'), 'the status')
  expect(document.activeElement).toBe(pane.find('.em'))
  press('u')
  await shown!.until(() => server!.emails.find((e) => e.id === 'm1')!.mailboxIds['mb-inbox'] === true, 'undone')
})

it('replies from the pane: the composer starts quoted, and Send & Archive sends and archives', async () => {
  const thread = await start()
  const pane = await shown!.render({ pane: { kind: 'email' }, thread: thread.id })
  await pane.click('Re: Lunch on Friday?')
  await shown!.until(() => pane.find('.em-subject')?.textContent === 'Re: Lunch on Friday?', 'the thread')
  await pane.click('.em-toolbar [aria-label="Reply"]')
  await shown!.until(() => Boolean(pane.find('.em-compose')), 'the composer')
  expect((pane.find('.em-compose input') as HTMLInputElement).value).toBe('Ada Lovelace <ada@example.com>')
  expect((pane.find('.em-body') as HTMLTextAreaElement).value).toMatch(/wrote:\n> Make it noon\./)
  await pane.click('Send & Archive')
  await shown!.until(() => server!.sent.length === 1, 'sent')
  await shown!.until(() => server!.emails.find((e) => e.id === 'm2')!.mailboxIds['mb-archive'] === true, 'archived')
  await shown!.until(() => !pane.find('.em-compose'), 'the composer closed')
})

it('asks over the composer before the agent sends, and sends on yes', async () => {
  const thread = await start([
    callTool('email_draft', { to: 'bob@example.com', subject: 'Hello Bob', body: 'Hi Bob' }),
    callTool('email_send', { draft_id: 'draft-1' }),
    say('Sent.'),
  ])
  await daemon!.dispatch('thread.send', { thread: thread.id, text: 'Write Bob' })
  await (await daemon!.watch<PendingSend[]>(PENDING, { scope: thread.id })).until((p) => p?.length === 1, 'waiting')
  const card = await shown!.render({ slot: 'composer.above', thread: thread.id })
  await shown!.until(() => card.text().includes('Hello Bob'), 'the card')
  expect(card.text()).toContain('bob@example.com')
  expect(server!.sent).toEqual([])
  await card.click('Send')
  await daemon!.idle(thread)
  expect(server!.sent).toHaveLength(1)
})

it('copies an email:<id> reference from the toolbar', async () => {
  const thread = await start()
  const pane = await shown!.render({ pane: { kind: 'email' }, thread: thread.id })
  await shown!.until(() => pane.find('.em-subject')?.textContent === 'You won a prize', 'the oldest thread')
  let copied = ''
  const origExec = document.execCommand
  document.execCommand = () => false
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => { copied = text } },
  })
  try {
    await pane.click('.em-toolbar [aria-label="Copy reference"]')
    await shown!.until(() => copied !== '', 'copied')
    expect(copied).toBe('[You won a prize](email:m5)')
    await shown!.until(() => pane.text().includes('copied reference'), 'status')
  } finally {
    document.execCommand = origExec
  }
})

it('shows the inbox count in the header', async () => {
  const thread = await start()
  const header = await shown!.render({ view: 'email.unread', place: 'header', thread: thread.id })
  await shown!.until(() => header.text().includes('4/5'), 'the count')
})

it('opens the Email pane as an email thread starts, and only in those', async () => {
  const thread = await start()
  expect((await daemon!.info(thread)).panes?.map((p) => p.kind)).toEqual(['email'])
  const other = await daemon!.dispatch<{ id: string }>('thread.start', { cwd: thread.cwd, noProfile: true })
  expect((await daemon!.info(other.id)).panes ?? []).toEqual([])
})

it('opens email: links in the Email pane of the thread they were followed in', async () => {
  const thread = await start()
  const link = shown!.linkHandler('email:m3', 'link', { thread: await daemon!.info(thread) })!
  const follow = async () => link.open('email:m3', { machine: 'local', thread: await daemon!.info(thread), beside: false, kind: 'link' })
  // Its pane, open since it started, shows the message: no second one.
  expect(await follow()).toBeUndefined()
  let panes = (await daemon!.info(thread)).panes!
  expect(panes.map((p) => [p.kind, p.params])).toEqual([['email', { message: 'm3' }]])
  expect((await daemon!.info(thread)).pane).toBe(panes[0]!.id)
  // Closed, a link opens it again on the message.
  await daemon!.dispatch('pane.close', { thread: thread.id, pane: panes[0]!.id })
  expect(await follow()).toBeUndefined()
  panes = (await daemon!.info(thread)).panes!
  expect(panes.map((p) => [p.kind, p.params])).toEqual([['email', { message: 'm3' }]])
})

it('shows the inbox count in the header of Email threads only', async () => {
  await start()
  const other = await shown!.render({ view: 'email.unread', place: 'header', thread: testThread({ profile: null }) }).catch(() => null)
  expect(other?.text() ?? '').toBe('')
})

it('email.compose with { draft } renders only the composer and closes on Send, Discard, and Close', async () => {
  const thread = await start()
  const makeDraft = async (subject: string) => {
    const { id } = await daemon!.dispatch<{ id: string }>('email.saveDraft', {
      draft: { to: 'ada@example.com', cc: '', bcc: '', subject, body: 'Hello Ada', markdown: false, attachments: [], inReplyTo: null, replaces: null },
    })
    return id
  }

  // Send: loads the draft, renders only the composer, sends, and closes the pane.
  const sendId = await makeDraft('Send test')
  const openedSend = await daemon!.dispatch<{ id: string }>('pane.open', { thread: thread.id, kind: 'email.compose', params: { draft: sendId } })
  const sendPane = await shown!.render({ pane: { id: openedSend.id, kind: 'email.compose', params: { draft: sendId } }, thread: thread.id })
  await shown!.until(() => Boolean(sendPane.find('.em-compose')), 'composer loaded')
  expect(sendPane.find('.em-list')).toBeNull()
  expect(sendPane.find('.em-sidebar')).toBeNull()
  expect(sendPane.find('.em-toolbar')).toBeNull()
  expect((sendPane.find('.em-compose input') as HTMLInputElement).value).toBe('ada@example.com')
  expect((sendPane.find('.em-body') as HTMLTextAreaElement).value).toBe('Hello Ada')
  await sendPane.click('Send')
  await shown!.until(() => server!.sent.length === 1, 'sent')
  await shown!.until(async () => !(await daemon!.info(thread)).panes?.some((p) => p.id === openedSend.id), 'pane closed on send')
  await sendPane.unmount()

  // Discard: deletes the draft and closes the pane.
  const discardId = await makeDraft('Discard test')
  const openedDiscard = await daemon!.dispatch<{ id: string }>('pane.open', { thread: thread.id, kind: 'email.compose', params: { draft: discardId } })
  const discardPane = await shown!.render({ pane: { id: openedDiscard.id, kind: 'email.compose', params: { draft: discardId } }, thread: thread.id })
  await shown!.until(() => Boolean(discardPane.find('.em-compose')), 'discard composer loaded')
  await discardPane.click('Discard')
  await shown!.until(() => !server!.emails.some((e) => e.id === discardId), 'draft deleted')
  await shown!.until(async () => !(await daemon!.info(thread)).panes?.some((p) => p.id === openedDiscard.id), 'pane closed on discard')
  await discardPane.unmount()

  // Close: keeps the draft and closes the pane.
  const closeId = await makeDraft('Close test')
  const openedClose = await daemon!.dispatch<{ id: string }>('pane.open', { thread: thread.id, kind: 'email.compose', params: { draft: closeId } })
  const closePane = await shown!.render({ pane: { id: openedClose.id, kind: 'email.compose', params: { draft: closeId } }, thread: thread.id })
  await shown!.until(() => Boolean(closePane.find('.em-compose')), 'close composer loaded')
  await closePane.click('Close')
  await shown!.until(async () => !(await daemon!.info(thread)).panes?.some((p) => p.id === openedClose.id), 'pane closed on close')
  expect(server!.emails.some((e) => e.id === closeId)).toBe(true)
  await closePane.unmount()
})

it('email.compose with { to, subject, body } prefills the composer without calling email.draft', async () => {
  const thread = await start()
  const beforeCalls = shown!.calls.length
  const pane = await shown!.render({
    pane: { id: 'p-prefill', kind: 'email.compose', params: { to: 'bob@example.com', subject: 'Quick note', body: 'See you at 3.' } },
    thread: thread.id,
  })
  await shown!.until(() => Boolean(pane.find('.em-compose')), 'prefilled composer')
  const inputs = Array.from(pane.container.querySelectorAll('.em-compose input')) as HTMLInputElement[]
  expect(inputs[0]?.value).toBe('bob@example.com')
  expect(inputs[2]?.value).toBe('Quick note')
  expect((pane.find('.em-body') as HTMLTextAreaElement).value).toBe('See you at 3.')
  expect(shown!.calls.slice(beforeCalls).some((c) => c.method === 'email.draft')).toBe(false)
})

it('opens Email in narrow mode with { draft } showing the composer instead of the inbox list', async () => {
  const thread = await start()
  const { id } = await daemon!.dispatch<{ id: string }>('email.saveDraft', {
    draft: { to: 'ada@example.com', cc: '', bcc: '', subject: 'Narrow draft', body: 'Draft body', markdown: false, attachments: [], inReplyTo: null, replaces: null },
  })
  const origRO = globalThis.ResizeObserver
  class NarrowResizeObserver {
    private cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) { this.cb = cb }
    observe(target: Element) { this.cb([{ target, contentRect: { width: 500, height: 800 } } as ResizeObserverEntry], this as unknown as ResizeObserver) }
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = NarrowResizeObserver as unknown as typeof ResizeObserver
  try {
    const pane = await shown!.render({ pane: { kind: 'email', params: { draft: id } }, thread: thread.id })
    await shown!.until(() => Boolean(pane.find('.em-compose')), 'composer shown in narrow pane')
    expect(pane.find('.em-narrow')).not.toBeNull()
    expect(pane.find('.em-list')).toBeNull()
    expect((pane.find('.em-body') as HTMLTextAreaElement).value).toBe('Draft body')
  } finally {
    globalThis.ResizeObserver = origRO
  }
})
