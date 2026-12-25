// The page in the sidebar's footer, in a window over fake machines, as a user has it: each machine by its thread's or
// its own name, how it stands and what it cost, what can be done to it (waking and deleting are the core's), what was
// left behind, the templates, New; and Settings' rows of what's copied to new VMs. With CM_LOOK=<dir>, each is written
// there as HTML too, to look at in a browser.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from 'superego/testing'
import { defineUiExtension } from 'superego/ui'
import ui, { Copies } from './ui.tsx'
import { about, ACTIONS, COPIES, GITHUB, KEY, METHODS, VALUE, type GitHubRepository, type GitHubView, type MachineView, type Overview } from './shared.ts'

const HOUR = 3600_000
const DAY = 24 * HOUR
const P = { project: { id: 'p1', name: 'Hamster Farm' }, provider: 'cubicle', size: 'small', steps: [], warnings: [] }
const VM = { icon: 'cloud', detail: 'Cubicle', noun: 'VM' }
const MACHINES: MachineView[] = [
  { ...P, id: 'cm-1', name: 'Fix the offline earnings', shown: 'awake', owned: true, thread: '12', link: 'link-1', cost: 0.031 },
  { ...P, id: 'cm-2', name: 'Import a beta save', shown: 'asleep', owned: true, thread: '14', link: 'link-2', cost: 0.07, expiresAt: Date.now() + 11.5 * DAY },
  { ...P, id: 'cm-3', name: 'beefy', shown: 'setup failed', owned: true, link: 'link-3', cost: 0.412, warnings: ['.agents/setup exited 1'], setup: { state: 'failed', at: Date.now() - HOUR, code: 1 } },
  { ...P, id: 'cm-4', name: 'Tidy the sprite sheet', shown: 'creating', thread: 'start.9', cost: 0.002, steps: [{ step: 'box', state: 'done', at: 0 }, { step: 'superego', state: 'running', at: 0 }] },
  { ...P, id: 'cm-5', name: 'scratch', shown: 'failed', removable: true, cost: 0.004, error: 'Installing Superego failed: exited 1; its log says why', retry: 'create' },
  { ...P, id: 'cm-6', name: 'spare', shown: 'asleep', owned: true, link: 'link-6', cost: 1.2, expiresAt: Date.now() + 9 * DAY },
]
const OVERVIEW: Overview = {
  configured: true, machines: MACHINES,
  templates: [{ snapshot: 's-p1', provider: 'cubicle', kind: 'project', project: 'p1', size: 'small', createdAt: Date.now() - 2.2 * DAY, state: 'complete' }, { snapshot: 's-base', provider: 'cubicle', kind: 'base', size: 'small', createdAt: Date.now() - HOUR, state: 'complete' }],
}
const OPTIONS = {
  projects: [{ id: 'p1', name: 'Hamster Farm', size: 'default', environment: 'farm', saveTemplate: true }, { id: 'p2', name: 'Superego' }],
  sizes: [{ id: 'small', label: 'Small · 2 vCPU, 4 GB', dollarsPerHour: 0.012 }, { id: 'default', label: 'Default · 4 vCPU, 8 GB', dollarsPerHour: 0.024 }],
  environments: ['farm', 'superego'],
}

let ui$: TestWindow | undefined
afterEach(async () => { await ui$?.unmount(); ui$ = undefined })
const body = () => document.body.textContent ?? ''
const button = (name: string, at = 0) => [...document.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') ?? b.textContent) === name)[at]!
const press = async (el: Element) => {
  const { PointerEvent: Pointer, MouseEvent: Mouse } = el.ownerDocument.defaultView as unknown as { PointerEvent: typeof PointerEvent; MouseEvent: typeof MouseEvent }
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) el.dispatchEvent(new (type.startsWith('pointer') ? Pointer : Mouse)(type, { bubbles: true, button: 0 }))
  await ui$!.settle()
}
const pick = async (name: string) => press([...document.querySelectorAll('[role="menuitem"]')].find((x) => x.textContent === name)!)
const look = async (name: string) => {
  if (!process.env.CM_LOOK) return
  await mkdir(process.env.CM_LOOK, { recursive: true })
  for (const s of document.querySelectorAll('select')) s.querySelector(`option[value="${s.value}"]`)?.setAttribute('selected', '')
  await writeFile(join(process.env.CM_LOOK, `${name}.html`), document.documentElement.outerHTML)
}

async function open(overview: Overview = OVERVIEW, more: Parameters<typeof fakeMachine>[0] = {}) {
  const home = fakeMachine({
    id: 'local', label: 'mac', extensions: ['cloud-machines'], features: ['away', 'places'], values: { [VALUE]: overview as never, jobs: {} },
    methods: {
      [METHODS.options]: () => OPTIONS,
      [METHODS.log]: ({ kind }) => ({ text: kind === 'setup' ? '==> Installing dependencies\n' : '==> Creating the Box\n' }),
      [METHODS.work]: () => ({ work: null, fresh: false, working: ['Pick a date format'], waiting: [] }),
      ...Object.fromEntries([...Object.values(ACTIONS), 'machine.wake', 'machine.delete'].map((id) => [id, () => null])),
    },
    ...more,
  })
  const its = MACHINES.filter((m) => m.link).map((m) => fakeMachine({
    id: m.link!, label: m.name, state: m.shown === 'asleep' ? 'asleep' : 'connected', ...(m.thread ? {} : { colour: 3 }),
    entry: { owner: 'cloud-machines', kind: VM, ...(m.thread ? { thread: m.thread } : {}) },
  }))
  ui$ = await mountUi({ extensions: [ui], machines: [home, ...its], window: true })
  await ui$.window!.click('Cloud machines')
  await ui$.settle()
  return { home, page: ui$.window! }
}
const ran = (home: { calls: { method: string; params?: any }[] }) => home.calls.filter((c) => c.method === 'action.run').map((c) => c.params)
const rowOf = (name: string) => [...document.querySelectorAll('.cm-row')].find((r) => r.querySelector('.cm-row__name')?.textContent === name)!

it('lists each machine by its thread or its name, how it stands and what it cost, with what can be done to it', async () => {
  const { home } = await open()
  const lines = [...document.querySelectorAll('.cm-page > .cm-list > .cm-row')].map((r) => [r.querySelector('.cm-row__name')?.textContent, r.querySelector('.cm-row__stands')?.textContent, r.querySelector('.cm-row__cost')?.textContent, r.querySelector('.superego-button')?.textContent])
  expect(lines).toEqual([
    ['Fix the offline earnings', 'Awake · Hamster Farm · Cubicle', '$0.03', 'Sleep'],
    ['Import a beta save', 'Asleep · Hamster Farm · Cubicle · Deleted by Cubicle in 12 days', '$0.07', 'Wake'],
    ['beefy', 'Awake, setup failed · Hamster Farm · Cubicle', '$0.41', 'Sleep'],
    ['Tidy the sprite sheet', 'Installing Superego · Hamster Farm · Cubicle', '<$0.01', ''],
    ['scratch', 'Failed · Hamster Farm · Cubicle', '<$0.01', 'Retry'],
    // A kept one is started before that, so it isn't deleted.
    ['spare', 'Asleep · Hamster Farm · Cubicle', '$1.20', 'Wake'],
  ])
  expect(rowOf('beefy').textContent).toContain('.agents/setup exited 1')
  expect(rowOf('scratch').textContent).toContain('Installing Superego failed: exited 1; its log says why')
  // How many run, and cost: awake, its setup failed or not, and being made.
  expect(document.querySelector('.psb-count, [class*="count"]')?.textContent).toBe('3')
  await look('page')
  for (const [name, does] of [['Fix the offline earnings', 'Sleep'], ['Import a beta save', 'Wake'], ['scratch', 'Retry']] as const) {
    await press([...rowOf(name).querySelectorAll('button')].find((b) => b.textContent === does)!)
  }
  expect(ran(home)).toEqual(expect.arrayContaining([
    { id: ACTIONS.sleep, params: { id: 'cm-1' } }, { id: 'machine.wake', params: { id: 'link-2' } }, { id: ACTIONS.retry, params: { id: 'cm-5' } },
  ]))
})

it('deletes and updates only what’s kept; one of a thread’s goes with its thread', async () => {
  const { home } = await open()
  const items = async (name: string) => { await press(button(`More for ${name}`)); return [...document.querySelectorAll('[role="menuitem"]')].map((x) => x.textContent) }
  expect(await items('Fix the offline earnings')).toEqual(['Show log…', 'Run setup again'])
  await pick('Show log…')
  expect(body()).toContain('Fix the offline earnings log')
  await press([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Close')!)
  expect(await items('beefy')).toEqual(['Show log…', 'Run setup again', 'Update Superego', 'Delete…'])
  await pick('Delete…')
  expect(body()).toContain('Delete beefy?')
  expect(body()).toContain('What isn’t committed is asked about, and its branches come to this computer first. At work or waiting there: Pick a date format.')
  await look('delete')
  await press([...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((b) => b.textContent === 'Delete')!)
  // As it was seen: kept, no thread's.
  expect(ran(home)).toContainEqual({ id: 'machine.delete', params: { id: 'link-3', thread: null } })
})

it('offers no way to delete one with work on it that isn’t taken over yet, saying why', async () => {
  const why = 'old-one isn\'t taken over: its Box doesn’t carry its label'
  await open({ ...OVERVIEW, machines: [{ ...P, id: 'cm-7', name: 'old-one', shown: 'awake', link: 'link-9', cost: 0, warnings: [why] }] })
  expect(rowOf('old-one').textContent).toContain(why)
  await press(button('More for old-one'))
  expect([...document.querySelectorAll('[role="menuitem"]')].map((x) => x.textContent)).toEqual(['Show log…', 'Run setup again'])
})

it('draws how a kept one is being put away with Superego’s own row', async () => {
  await open(OVERVIEW, { values: { [VALUE]: OVERVIEW as never, jobs: { 'link-3/': { id: 'j', token: 't', what: 'delete', state: 'failed', title: 'Not deleted: main is already a branch here, with other commits', since: 0, choices: [{ id: 'other', label: 'Bring it as main-2', style: 'primary' }] } } } })
  expect(rowOf('beefy').textContent).toContain('Not deleted: main is already a branch here, with other commits')
  expect(rowOf('beefy').textContent).toContain('Bring it as main-2')
})

it('makes a kept one by the name it’s given, with what its project had last, saying plainly what a template holds', async () => {
  const { home } = await open()
  await press(button('New…'))
  expect((button('Create') as HTMLButtonElement).disabled).toBe(true)
  await ui$!.type('[role="dialog"] input', 'Big One')
  const select = document.querySelector('[role="dialog"] select') as HTMLSelectElement
  select.value = 'p1'
  select.dispatchEvent(new (select.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event('change', { bubbles: true }))
  await ui$!.settle()
  expect(body()).toContain('The template is a copy of the whole disk after .agents/setup: everything it wrote')
  await look('new')
  await press(button('Create'))
  expect(ran(home)).toContainEqual({ id: ACTIONS.create, params: { size: 'default', name: 'big-one', project: 'p1', saveTemplate: true, environment: 'farm' } })
})

it('asks before a template is rebuilt or deleted, and before what was left behind is', async () => {
  const { home } = await open({ ...OVERVIEW, left: [{ provider: 'cubicle', box: 'b-9', name: 'lost-one' }] })
  expect(rowOf('Hamster Farm').querySelector('.cm-row__stands')?.textContent).toBe('Cubicle · 2 days old')
  await press(button('Rebuild'))
  expect(body()).toContain('Rebuild Hamster Farm’s template?')
  expect(ran(home).some((p) => p.id === ACTIONS.rebuild)).toBe(false)
  await press([...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((b) => b.textContent === 'Rebuild')!)
  expect(ran(home)).toContainEqual({ id: ACTIONS.rebuild, params: { project: 'p1' } })
  expect(rowOf('lost-one').querySelector('.cm-row__stands')?.textContent).toContain('Stopped · Cubicle')
  await press([...rowOf('lost-one').querySelectorAll('button')].find((b) => b.textContent === 'Delete…')!)
  await press([...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((b) => b.textContent === 'Delete')!)
  expect(ran(home)).toContainEqual({ id: ACTIONS.removeLeft, params: { box: 'b-9' } })
})

it('says in a VM’s own thread that its setup failed, with the log, until it’s dismissed; the next failure is said again', async () => {
  const setup = (at: number) => ({ state: 'failed' as const, at, code: 1, said: '.agents/setup exited 1' })
  const machines = (at: number): MachineView[] => [{ ...MACHINES[0]!, shown: 'setup failed', setup: setup(at) }, { ...MACHINES[2]!, setup: setup(at) }]
  const home = fakeMachine({
    id: 'local', label: 'mac', extensions: ['cloud-machines'], features: ['away', 'places'], values: { [VALUE]: { ...OVERVIEW, machines: machines(Date.now()) } as never },
    threads: [testThread({ id: 'here', title: 'Here' })], methods: { [METHODS.log]: ({ id, kind }) => ({ text: `${id} ${kind}: pnpm: not found` }) },
  })
  const vm = fakeMachine({ id: 'link-1', label: 'Fix the offline earnings', entry: { owner: 'cloud-machines', kind: VM, thread: '12' }, threads: [testThread({ id: '12', title: 'Fix the offline earnings' }), testThread({ id: '13', title: 'A lane' })] })
  const kept = fakeMachine({ id: 'link-3', label: 'beefy', entry: { owner: 'cloud-machines', kind: VM }, threads: [testThread({ id: '5', title: 'Any' })] })
  ui$ = await mountUi({ extensions: [ui], machines: [home, vm, kept], window: true })
  const said = async (machine: string, thread: string) => { await ui$!.select({ machine, thread }); await ui$!.settle(); return document.querySelector('.cm-note')?.textContent }
  expect(await said('link-1', '12')).toBe('.agents/setup exited 1Show log')
  await look('setup-failed')
  await press(button('Show log'))
  await ui$.until(() => body().includes('cm-1 setup: pnpm: not found'), 'its log')
  await press([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Close')!)
  // Not in a lane's, nor a thread's of this computer; in a kept one's, whichever.
  expect(await said('link-1', '13')).toBeUndefined()
  expect(await said('local', 'here')).toBeUndefined()
  expect(await said('link-3', '5')).toBe('.agents/setup exited 1Show log')
  await said('link-1', '12')
  await press(button('Dismiss'))
  expect(document.querySelector('.cm-note')).toBeNull()
  await said('local', 'here')
  expect(await said('link-1', '12')).toBeUndefined()
  home.setValue(VALUE, { ...OVERVIEW, machines: machines(Date.now() + 1) } as never)
  await ui$.until(() => document.querySelector('.cm-note') !== null, 'said again')
  home.setValue(VALUE, { ...OVERVIEW, machines: [{ ...machines(0)[0]!, shown: 'awake', setup: { state: 'ok', at: 1 } }] } as never)
  await ui$.until(() => document.querySelector('.cm-note') === null, 'gone once it ran')
})

it('says what it needs before there’s a key', async () => {
  const { page } = await open({ configured: false, machines: [], templates: [] })
  expect(page.text()).toContain('Needs a Cubicle API key.')
  expect(page.text()).toContain('Open Settings')
})

it('Settings: a switch for each thing copied, off, with what’s there; nothing there can’t be turned on', async () => {
  const rows = [
    { key: KEY.copyInstructions, title: 'Global instructions', detail: '~/.agents/AGENTS.md', on: false },
    { key: KEY.copySkills, title: 'Skills', detail: '64 in ~/.agents/skills; 4 linked from elsewhere stay here', on: true },
    { key: KEY.copyProfiles, title: 'Profiles', detail: 'lead, quick, review', on: false },
    { key: KEY.copyLocal, title: 'This computer’s instructions', detail: 'No ~/.agents/AGENTS.local.md', on: false, missing: true },
  ]
  const home = fakeMachine({ id: 'local', label: 'mac', extensions: ['cloud-machines'], methods: { 'settings.set': () => null } })
  // Settings gives its component the section: drawn here in a pane of the test's own.
  const section = { id: COPIES, title: 'Copied to new cloud VMs', order: 71, settings: [], data: { rows } as never }
  const probe = defineUiExtension({ name: 'probe', version: '1.0.0', api: about.api, title: 'Probe', description: 'x', setup(superego) { superego.pane('probe', { title: 'Probe', component: () => <Copies target="local" section={section} /> }) } })
  ui$ = await mountUi({ extensions: [ui, probe], machines: [home] })
  await ui$.render({ pane: { kind: 'probe', params: {} }, thread: testThread({ id: 't1' }) })
  await ui$.settle()
  const switches = [...document.querySelectorAll('[role="switch"]')]
  expect(switches.map((s) => [s.getAttribute('aria-label'), s.getAttribute('aria-checked'), s.hasAttribute('data-disabled') || (s as HTMLButtonElement).disabled])).toEqual([
    ['Global instructions', 'false', false], ['Skills', 'true', false], ['Profiles', 'false', false], ['This computer’s instructions', 'false', true],
  ])
  await look('settings')
  await press(switches[0]!)
  expect(ran(home)).toContainEqual({ id: 'settings.set', params: { key: KEY.copyInstructions, value: true } })
  expect(document.querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('true')
})

const APP = { name: 'superego-vms-1a2b3c', owner: 'acme', install: 'https://github.com/apps/superego-vms-1a2b3c/installations/new', settings: 'https://github.com/settings/apps/superego-vms-1a2b3c/advanced' }
const GLOBEX = { name: 'superego-vms-4d5e6f', owner: 'globex', organization: true as const, install: 'https://github.com/apps/superego-vms-4d5e6f/installations/new', settings: 'https://github.com/organizations/globex/settings/apps/superego-vms-4d5e6f/advanced' }

it('connects an account or an organization from the page, lists each with its repositories, and lets one go once asked', async () => {
  let asked = 0
  const { home } = await open(OVERVIEW, {
    values: { [VALUE]: OVERVIEW as never, jobs: {}, [GITHUB]: { apps: [], projects: [] } satisfies GitHubView as never },
    methods: {
      [METHODS.options]: () => OPTIONS, [METHODS.github]: () => null,
      [METHODS.githubAccess]: () => { if (asked++ === 0) throw new Error('It couldn’t be read'); return [{ project: 'p1', name: 'Hamster Farm', repository: 'acme/farm', own: true, on: false }, { project: 'p2', name: 'Superego', repository: 'globex/app', own: false, on: false }] },
      ...Object.fromEntries(Object.values(ACTIONS).map((id) => [id, () => id === ACTIONS.githubConnect ? { url: 'http://127.0.0.1:5000/page' } : null])),
    },
  })
  const opened = vi.fn()
  window.open = opened
  const said = () => document.querySelector('.cm-github')!.textContent!
  const dialog = () => document.querySelector('[role="dialog"]')
  const choose = async (value: string) => {
    const select = dialog()!.querySelector('select')!
    select.value = value
    select.dispatchEvent(new (select.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event('change', { bubbles: true }))
    await ui$!.settle()
  }
  expect(said()).toContain('Not connected')
  await look('github-connect')
  // The user's own account, unless they say otherwise.
  await press(button('Connect GitHub…'))
  expect([...dialog()!.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Your own account', 'An organization’s'])
  await press(button('Go on to GitHub'))
  expect(ran(home)).toContainEqual({ id: ACTIONS.githubConnect, params: {} })
  // This window is a browser's, on the computer itself: a page opens there by a press alone.
  expect(opened).not.toHaveBeenCalled()
  const link = [...dialog()!.querySelectorAll('a')].find((a) => a.textContent === 'Open GitHub')!
  expect(link.getAttribute('href')).toBe('http://127.0.0.1:5000/page')
  await press(link)
  await ui$!.until(() => dialog() === null, 'the dialog gone')
  home.setValue(GITHUB, { apps: [], projects: [], connecting: { until: 0 } } satisfies GitHubView as never)
  await ui$!.until(() => said().includes('Confirm the App in the browser on this computer'), 'confirming')
  await press(button('Cancel'))
  expect(ran(home)).toContainEqual({ id: ACTIONS.githubCancel, params: {} })
  home.setValue(GITHUB, { apps: [{ ...APP, repositories: [] }], projects: [] } satisfies GitHubView as never)
  await ui$!.until(() => said().includes('on no repositories yet'), 'connected')
  await press(button('Choose repositories'))
  expect(opened).toHaveBeenLastCalledWith(APP.install, '_blank', 'noopener,noreferrer')

  // Then an organization, named: said who can.
  await press(button('Connect another account…'))
  expect([...dialog()!.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['An organization’s'])
  await choose('organization')
  expect(dialog()!.textContent).toContain('Only its owners, and those they let manage all its GitHub Apps, can connect it.')
  expect((button('Go on to GitHub') as HTMLButtonElement).disabled).toBe(true)
  await ui$!.type('[role="dialog"] input', 'globex')
  await look('github-organization')
  await press(button('Go on to GitHub'))
  expect(ran(home)).toContainEqual({ id: ACTIONS.githubConnect, params: { organization: 'globex' } })
  await press([...dialog()!.querySelectorAll('a')].find((a) => a.textContent === 'Open GitHub')!)
  home.setValue(GITHUB, { apps: [{ ...APP, repositories: [] }], projects: [], connecting: { until: 0, organization: 'globex', who: 'Only globex’s owners can.' } } satisfies GitHubView as never)
  await ui$!.until(() => said().includes('Confirm the App for globex in the browser') && said().includes('Page not found on GitHub? Only globex’s owners can.'), 'who can')
  await look('github-confirm')
  home.setValue(GITHUB, { projects: [{ id: 'p1', repository: 'acme/farm' }, { id: 'p2', repository: 'globex/app' }], apps: [{ ...APP, repositories: ['acme/farm', 'acme/barn'] }, { ...GLOBEX, all: true, repositories: ['globex/app'] }] } satisfies GitHubView as never)
  await ui$!.until(() => document.querySelectorAll('.cm-github [data-owner]').length === 2, 'both')
  expect([...document.querySelectorAll('.cm-github [data-owner]')].map((r) => [r.querySelector('.cm-row__name')!.textContent, r.querySelector('.cm-row__stands')!.textContent])).toEqual([
    ['acme', 'superego-vms-1a2b3c · on farm, barn'], ['globex', 'superego-vms-4d5e6f · all repositories'],
  ])
  await look('github-connected')
  // Which of a kept one's projects have it; a thread's own has none to give.
  await press(button('More for beefy'))
  await pick('GitHub access…')
  const switches = () => [...document.querySelectorAll('[role="dialog"] [role="switch"]')]
  // A8: what's in the way of listing them is said, with a way on.
  await ui$!.until(() => dialog()?.textContent?.includes('It couldn’t be read') === true, 'why there’s nothing')
  await press(button('Try again'))
  await ui$!.until(() => switches().length === 2, 'its projects')
  // Its own by that project's switch alone.
  expect(switches().map((x) => [x.getAttribute('aria-label'), x.getAttribute('aria-checked')])).toEqual([['acme/farm', 'true'], ['globex/app', 'false']])
  await look('github-kept')
  await press(switches()[1]!)
  expect(ran(home)).toContainEqual({ id: ACTIONS.githubOn, params: { id: 'cm-3', project: 'p2', repository: 'globex/app', on: true } })
  await press([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === 'Close')!)

  await press(button('Disconnect…', 1))
  expect(body()).toContain('Disconnect globex?')
  expect(ran(home).some((p) => p.id === ACTIONS.githubDisconnect)).toBe(false)
  await press([...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((b) => b.textContent === 'Disconnect')!)
  expect(ran(home)).toContainEqual({ id: ACTIONS.githubDisconnect, params: { owner: 'globex' } })
  home.setValue(GITHUB, { projects: [], apps: [{ ...APP, repositories: ['acme/farm'] }] } satisfies GitHubView as never)
  await ui$!.until(() => Boolean(document.querySelector('.cm-github__note a')), 'where it’s deleted')
  expect(document.querySelector('.cm-github__note')!.textContent).toContain('globex’s App')
  expect(document.querySelector('.cm-github__note a')!.getAttribute('href')).toBe(GLOBEX.settings)
})

it('a project’s settings have a switch for each repository its checkouts are of, off; or say what’s missing, with where that’s done', async () => {
  let its: GitHubRepository[] = [{ on: false, repository: 'globex/farm', missing: 'GitHub isn’t connected for globex.', fix: { label: 'Connect globex', connect: { owner: 'globex', organization: true } } }]
  const project = { id: 'p1', name: 'Hamster Farm', settings: {}, paths: ['/farm'], createdAt: 0, updatedAt: 0 }
  const home = fakeMachine({
    id: 'local', label: 'mac', extensions: ['cloud-machines'], values: { [GITHUB]: { projects: [], apps: [{ ...APP, repositories: [] }] } satisfies GitHubView as never },
    methods: { [METHODS.githubProject]: () => ({ repositories: its }), [ACTIONS.githubAllow]: () => null, [ACTIONS.githubConnect]: () => ({ url: 'http://127.0.0.1:5000/page' }) },
  })
  window.open = vi.fn()
  ui$ = await mountUi({ extensions: [ui], machines: [home] })
  await ui$.render({ slot: 'project.settings', props: { project } as never, thread: testThread({ id: 't1' }) })
  const row = () => document.querySelector('.project-setting')!
  const flip = (at = 0) => document.querySelectorAll<HTMLButtonElement>('.project-setting [role="switch"]')[at]!
  // Connected from here, in the app, the organization is the repository's.
  const at = window.location.href
  const move = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url)
  move('file:///Applications/Superego.app/index.html')
  await ui$.until(() => row().textContent!.includes('GitHub isn’t connected for globex.'), 'whose')
  await look('github-project-connect')
  await press(button('Connect globex…'))
  expect((document.querySelector('[role="dialog"] input') as HTMLInputElement).value).toBe('globex')
  await press(button('Go on to GitHub'))
  expect(ran(home)).toContainEqual({ id: ACTIONS.githubConnect, params: { organization: 'globex' } })
  // It opens by itself.
  expect(window.open).toHaveBeenCalledWith('http://127.0.0.1:5000/page', '_blank', 'noopener,noreferrer')
  move(at)
  home.setValue(GITHUB, { projects: [], apps: [], connecting: { until: 0, organization: 'globex', who: 'Only its owners can.' } } satisfies GitHubView as never)
  await ui$.until(() => row().textContent!.includes('Confirm the App for globex'), 'being connected')
  its = [{ on: false, repository: 'globex/farm', missing: 'The App isn’t on globex/farm.', fix: { label: 'Add it on GitHub', url: GLOBEX.install } }]
  home.setValue(GITHUB, { projects: [], apps: [{ ...GLOBEX, repositories: [] }] } satisfies GitHubView as never)
  await ui$.until(() => row().textContent!.includes('The App isn’t on globex/farm.'), 'what’s missing')
  expect(row().querySelector('a')!.getAttribute('href')).toBe(GLOBEX.install)
  expect(flip().hasAttribute('data-disabled') || flip().disabled).toBe(true)
  // Checkouts of two: each by its name.
  its = [{ on: false, repository: 'globex/farm' }, { on: false, repository: 'globex/barn' }]
  home.setValue(GITHUB, { projects: [], apps: [{ ...GLOBEX, repositories: ['globex/farm'] }] } satisfies GitHubView as never)
  await ui$.until(() => document.querySelectorAll('.project-setting').length === 2, 'both')
  expect(flip(1).getAttribute('aria-label')).toBe('GitHub access on cloud VMs: globex/barn')
  await look('github-project-several')
  await press(flip(1))
  expect(ran(home)).toContainEqual({ id: ACTIONS.githubAllow, params: { project: 'p1', repository: 'globex/barn', on: true } })
  its = [{ on: true, repository: 'globex/farm' }]
  home.setValue(GITHUB, { projects: [{ id: 'p1', repository: 'globex/farm' }], apps: [{ ...GLOBEX, repositories: ['globex/farm'] }] } satisfies GitHubView as never)
  await ui$.until(() => flip().getAttribute('aria-checked') === 'true', 'on')
  expect(row().textContent).toContain('can push to globex/farm, any branch GitHub doesn’t protect')
  // P1: what a push reaches besides.
  expect(row().textContent).toContain('A push runs the repository’s workflows, so agents there can reach the secrets those use.')
  await look('github-project')
  // P2: a person's own is connected as them.
  its = [{ on: false, repository: 'alice/app', missing: 'GitHub isn’t connected for alice.', fix: { label: 'Connect alice', connect: { owner: 'alice' } } }]
  home.setValue(GITHUB, { projects: [], apps: [] } satisfies GitHubView as never)
  await ui$.until(() => row().textContent!.includes('connected for alice'), 'alice’s')
  await press(button('Connect alice…'))
  await press(button('Go on to GitHub'))
  expect(ran(home)).toContainEqual({ id: ACTIONS.githubConnect, params: { account: 'alice' } })
})

it('O4: a project’s settings on a VM made here say nothing of GitHub, nor ask the VM, whatever it says it runs', async () => {
  const asked = vi.fn(() => ({ repositories: [] }))
  const project = { id: 'p1', name: 'Hamster Farm', settings: {}, paths: ['/farm'], createdAt: 0, updatedAt: 0 }
  const vm = fakeMachine({ id: 'link-3', label: 'beefy', extensions: ['cloud-machines'], entry: { owner: 'cloud-machines', kind: VM }, methods: { [METHODS.githubProject]: asked }, threads: [testThread({ id: '5', title: 'Any' })] })
  const home = fakeMachine({ id: 'local', label: 'mac', extensions: ['cloud-machines'], values: { [GITHUB]: { projects: [], apps: [] } as never } })
  ui$ = await mountUi({ extensions: [ui], machines: [home, vm] })
  await ui$.render({ slot: 'project.settings', props: { project } as never, machine: 'link-3', thread: '5' } as never)
  await ui$.settle()
  expect(document.querySelector('.project-setting')).toBeNull()
  expect(asked).not.toHaveBeenCalled()
})

it('A3: on another computer than the one that makes the VMs, it’s to be connected there; nothing opens here', async () => {
  const project = { id: 'p1', name: 'Hamster Farm', settings: {}, paths: ['/farm'], createdAt: 0, updatedAt: 0 }
  const its = { repositories: [{ on: false, repository: 'globex/farm', missing: 'GitHub isn’t connected for globex.', fix: { label: 'Connect globex', connect: { owner: 'globex', organization: true } } }] }
  const values = { [VALUE]: OVERVIEW as never, jobs: {}, [GITHUB]: { projects: [], apps: [] } satisfies GitHubView as never }
  const says = async () => {
    await ui$!.render({ slot: 'project.settings', props: { project } as never, thread: testThread({ id: 't1' }) })
    await ui$!.until(() => document.querySelector('.project-setting')?.textContent?.includes('isn’t connected for globex') === true, 'the row')
    return { text: `${document.querySelector('.cm-github')!.textContent} ${document.querySelector('.project-setting')!.textContent}`, connect: [...document.querySelectorAll('button')].filter((b) => b.textContent?.startsWith('Connect')).length }
  }
  const at = window.location.href
  const move = (url: string) => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url)
  try {
    // A browser on another device; then one on the computer itself.
    move('https://mac.tail1234.ts.net/')
    await open(OVERVIEW, { values, methods: { [METHODS.options]: () => OPTIONS, [METHODS.githubProject]: () => its } })
    const there = await says()
    await look('github-elsewhere')
    expect(there.connect).toBe(0)
    expect(there.text.split('Connect in Superego on mac.').length).toBe(3)
    await ui$!.unmount()
    move('http://127.0.0.1:4400/')
    await open(OVERVIEW, { values, methods: { [METHODS.options]: () => OPTIONS, [METHODS.githubProject]: () => its } })
    const here = await says()
    expect(here.connect).toBe(2)
    expect(here.text).not.toContain('Connect in Superego')
  } finally { move(at) }
})
