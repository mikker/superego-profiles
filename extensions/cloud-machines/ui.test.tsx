// The page in the sidebar's footer, in a window over a fake machine: each machine as it stands with what can be done
// to it, the templates, New with the template choice said plainly, Delete saying what isn't landed, and a thread of a
// sleeping machine opened waking it. With CM_LOOK=<dir>, the page's HTML is written there too, to look at in a browser.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { fakeMachine, mountUi, testThread, type TestWindow } from 'superego/testing'
import ui from './ui.tsx'
import { ACTIONS, METHODS, VALUE, type MachineView, type Overview } from './shared.ts'

const HOUR = 3600_000
const steps = (until: number, state: 'running' | 'failed' = 'running') => (['box', 'claim', 'tools', 'superego', 'base-template', 'checkout', 'setup'] as const)
  .slice(0, until + 1).map((step, i) => ({ step, state: i < until ? 'done' as const : state, at: 0, ...(step === 'box' && i < until ? { note: 'from the base template' } : {}) }))

const MACHINES: MachineView[] = [
  { id: 'cm-1', name: 'tenner-k3f2', shown: 'awake', size: 'default', project: { id: 'p1', name: '10er' }, environment: 'tenner', link: 'link-1', steps: [], warnings: [], cost: 0.412, setup: { state: 'ok', at: Date.now() - 3 * HOUR, code: 0 } },
  { id: 'cm-2', name: 'superego-9xq1', shown: 'asleep', size: 'small', project: { id: 'p2', name: 'Superego' }, link: 'link-2', steps: [], warnings: [], cost: 0.087, work: { at: Date.now() - 5 * HOUR, branches: ['superego/fix-dates'], dirty: [] } },
  { id: 'cm-3', name: 'tenner-p0w8', shown: 'setup failed', size: 'small', project: { id: 'p1', name: '10er' }, link: 'link-3', steps: [], warnings: ['.agents/setup exited 1'], cost: 0.021, setup: { state: 'failed', at: Date.now() - HOUR, code: 1 } },
  { id: 'cm-4', name: 'gunk-2mtt', shown: 'creating', size: 'small', project: { id: 'p3', name: 'Gunk' }, steps: steps(3), warnings: [], cost: 0.002 },
  { id: 'cm-5', name: 'scratch-1a2b', shown: 'failed', size: 'small', steps: steps(3, 'failed'), error: 'Installing Superego failed: exited 1; its log says why', warnings: [], cost: 0.004 },
]
const OVERVIEW: Overview = {
  configured: true, machines: MACHINES,
  templates: [{ kind: 'base', size: 'small', createdAt: Date.now() - 26 * HOUR, state: 'complete' }, { kind: 'project', project: 'p1', size: 'small', createdAt: Date.now() - 3 * HOUR, state: 'complete' }],
}
const OPTIONS = {
  projects: [{ id: 'p1', name: '10er', environment: 'tenner', saveTemplate: true }, { id: 'p2', name: 'Superego' }, { id: 'p3', name: 'Gunk' }],
  sizes: [{ id: 'small', label: 'Small · 2 vCPU, 4 GB', dollarsPerHour: 0.012 }, { id: 'default', label: 'Default · 4 vCPU, 8 GB', dollarsPerHour: 0.024 }],
  environments: ['tenner', 'superego'],
}

let ui$: TestWindow | undefined
afterEach(async () => { await ui$?.unmount(); ui$ = undefined })

async function open(overview: Overview = OVERVIEW, more: Parameters<typeof fakeMachine>[0] = {}) {
  const home = fakeMachine({
    id: 'local', label: 'mac', extensions: ['cloud-machines'], values: { [VALUE]: overview as never },
    methods: {
      [METHODS.options]: () => OPTIONS,
      [METHODS.log]: ({ kind }) => ({ text: kind === 'setup' ? '==> Installing Ruby and JavaScript dependencies\nBundle complete!\n' : '==> Creating the Box\n' }),
      [METHODS.work]: ({ id }) => MACHINES.find((m) => m.id === id)?.work ?? { at: Date.now(), branches: [], dirty: [] },
      [ACTIONS.create]: () => ({ id: 'cm-9', name: 'x' }), [ACTIONS.remove]: () => null, [ACTIONS.wake]: () => null, [ACTIONS.sleep]: () => null,
      [ACTIONS.retry]: () => null, [ACTIONS.setup]: () => null, [ACTIONS.rebuild]: () => null,
    },
    ...more,
  })
  ui$ = await mountUi({ extensions: [ui], machines: [home], window: true })
  await ui$.window!.click('Cloud machines')
  return { ui: ui$, home, page: ui$.window! }
}

it('lists each machine as it stands, with its size, its cost so far as an estimate, and what can be done to it', async () => {
  const { page, home } = await open()
  const text = page.text()
  for (const words of ['tenner-k3f2', 'Awake', '10er · default · tenner', '$0.41 so far (est.)', 'Asleep', 'Setup failed', '.agents/setup exited 1',
    'Creating', 'Installing Superego', 'Failed', 'Installing Superego failed: exited 1; its log says why', 'Templates', 'Base', 'Rebuild']) {
    expect(text).toContain(words)
  }
  if (process.env.CM_LOOK) {
    await mkdir(process.env.CM_LOOK, { recursive: true })
    await writeFile(join(process.env.CM_LOOK, 'page.html'), document.documentElement.outerHTML)
  }
  await page.click('Wake')
  expect(home.calls).toContainEqual({ method: 'action.run', params: { id: ACTIONS.wake, params: { id: 'cm-2' } } })
  await page.click('Retry')
  expect(home.calls).toContainEqual({ method: 'action.run', params: { id: ACTIONS.retry, params: { id: 'cm-5' } } })
})

it('asks before deleting, saying what isn’t landed there', async () => {
  const { page, home } = await open({ ...OVERVIEW, machines: [MACHINES[1]!] })
  await page.click('Delete')
  await ui$!.settle()
  expect(page.text()).toContain('Delete superego-9xq1?')
  expect(page.text()).toContain('It has 1 unlanded branch (superego/fix-dates), as of 5 h ago. Its Box and disk go; this can\'t be undone.')
  if (process.env.CM_LOOK) await writeFile(join(process.env.CM_LOOK, 'delete.html'), document.documentElement.outerHTML)
  await page.click('button.superego-button--danger, [role="dialog"] button:last-child')
  expect(home.calls).toContainEqual({ method: 'action.run', params: { id: ACTIONS.remove, params: { id: 'cm-2' } } })
})

it('makes a new one for a project with its remembered environment, saying plainly what a template holds', async () => {
  const { page, home } = await open()
  await page.click('New')
  await ui$!.settle()
  const select = page.container.ownerDocument.querySelector('[role="dialog"] select') as HTMLSelectElement
  select.value = 'p1'
  select.dispatchEvent(new (select.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event('change', { bubbles: true }))
  await ui$!.settle()
  const body = () => page.container.ownerDocument.body.textContent ?? ''
  expect(page.container.ownerDocument.querySelector('[aria-label="Save a template after setup"]')).not.toBeNull()
  expect(body()).toContain('a config/master.key or .env it made is in it, and in every machine made from it')
  if (process.env.CM_LOOK) {
    for (const s of document.querySelectorAll('select')) s.querySelector(`option[value="${s.value}"]`)?.setAttribute('selected', '')
    await writeFile(join(process.env.CM_LOOK, 'new.html'), document.documentElement.outerHTML)
  }
  await page.click('Create')
  expect(home.calls).toContainEqual({ method: 'action.run', params: { id: ACTIONS.create, params: { size: 'small', project: 'p1', saveTemplate: true, environment: 'tenner' } } })
})

it('says where the key goes before there is one', async () => {
  const { page } = await open({ configured: false, machines: [], templates: [] })
  expect(page.text()).toContain('A Cubicle API key in Settings → Cloud machines.')
})

it('wakes a sleeping machine when a thread of it is opened', async () => {
  const home = fakeMachine({ id: 'local', label: 'mac', extensions: ['cloud-machines'], values: { [VALUE]: OVERVIEW as never }, methods: { [ACTIONS.wake]: () => null } })
  const box = fakeMachine({ id: 'link-2', label: 'superego-9xq1', state: 'disabled', threads: [testThread({ id: 't1', title: 'Fix the dates' })] })
  ui$ = await mountUi({ extensions: [ui], machines: [home, box], window: true })
  await ui$.select({ machine: 'link-2', thread: 't1' })
  await ui$.settle()
  expect(home.calls).toContainEqual({ method: 'action.run', params: { id: ACTIONS.wake, params: { link: 'link-2' } } })
})
