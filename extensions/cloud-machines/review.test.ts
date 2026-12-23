// What a review of cloud-machines found, each shown failing before its fix: Boxes left awake or unrecorded after a
// failure, Run setup again run once, templates lost or deleted for nothing, unlanded work said nowhere, lanes left
// unlandable, a project named Superego, push hooks, credentials in an origin, the ssh host key, states the row didn't
// show, and things that kept a Box awake or blocked for good. Against the stand-in that doesn't flatter: slow and
// failing creates, pending snapshots, reconnects that start a paused Box, a disabled machine's watch hearing nothing.
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { testThread } from 'superego/testing'
import { HOST_KEY } from './fake-cubicle.ts'
import { ACTIONS, KEY, type Before } from './shared.ts'
import { git, idle, repo, SETUP, working, world } from './test-world.ts'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

it('B1: a machine that fails once added is disabled before its Box is paused, so the reconnect can’t wake it; Retry enables it again', async () => {
  const w = await world()
  w.machines.answers['project.join'] = () => { throw new Error('join refused') }
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'failed', 'failed')
  expect(m.error).toBe('Starting Superego failed: join refused')
  await wait(400)
  expect(w.box(id).state).toBe('paused')
  expect(w.machines.links.get('link-1')!.enabled).toBe(false)
  delete w.machines.answers['project.join']
  await w.daemon.dispatch(ACTIONS.retry, { id })
  await w.until(id, (x) => x.shown === 'awake', 'awake after retry')
  expect(w.machines.links.get('link-1')!.enabled).toBe(true)
}, 30_000)

it('B1: a wake that never connects disables the machine again and pauses its Box, saying so, with Retry', async () => {
  const w = await world({ idleMs: 200, connectMs: 300 })
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  w.machines.show(m.link!, [idle('t1')])
  await w.until(id, (x) => x.shown === 'asleep', 'asleep', 10_000)
  w.machines.state.stuck = true
  await expect(w.daemon.dispatch(ACTIONS.wake, { id })).rejects.toThrow(/Waking failed: Superego there didn't answer/)
  const after = await w.until(id, (x) => x.shown === 'asleep' && x.retry === 'wake', 'asleep again')
  expect(after.warnings.join()).toContain('Waking failed')
  await wait(300)
  expect(w.machines.links.get(m.link!)!.enabled).toBe(false)
  expect(w.box(id).state).toBe('paused')
}, 30_000)

it('B2: a Box that ends failed is recorded, taken up again by Retry rather than a second made, and deleted by Delete', async () => {
  const w = await world()
  w.fake.failNextCreate('The guest kernel panicked')
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'failed', 'failed')
  expect(m.error).toContain('the Box failed: The guest kernel panicked')
  expect(w.rec(id).boxId).toBe(w.box(id).id)
  await w.daemon.dispatch(ACTIONS.retry, { id })
  await w.until(id, (x) => x.shown === 'awake', 'awake after retry')
  expect(w.fake.boxes.size).toBe(1)

  w.fake.failNextCreate('again')
  const other = await w.create()
  await w.until(other.id, (x) => x.shown === 'failed', 'second failed')
  await w.daemon.dispatch(ACTIONS.remove, { id: other.id })
  await w.overview.until((o) => !o.machines.some((x) => x.id === other.id), 'gone')
  expect(w.fake.boxes.size).toBe(1)
}, 30_000)

it('B2: a restart while the Box is still starting, with the idle setting changed meanwhile, takes up that Box', async () => {
  const w = await world({ createMs: 1_500 })
  const { id } = await w.create()
  await w.daemon.until(() => w.fake.boxes.size === 1, 'a Box')
  await w.daemon.dispatch('settings.set', { key: KEY.idleMinutes, value: 7 })
  await w.daemon.restart()
  await w.until(id, (x) => x.shown === 'awake', 'awake after restart', 20_000)
  expect(w.fake.boxes.size).toBe(1)
}, 40_000)

it('1: Run setup again runs again every time', async () => {
  const w = await world()
  const { id } = await w.create()
  await w.until(id, (x) => x.shown === 'awake', 'awake')
  for (const n of [2, 3]) {
    await w.daemon.dispatch(ACTIONS.setup, { id })
    await w.daemon.until(async () => (await readFile(join(w.box(id).home, 'setup.runs'), 'utf8')).trim().split('\n').length === n, `run ${n}`, 10_000)
  }
}, 30_000)

it('2: a create refused for its environment keeps the template it was to start from', async () => {
  const w = await world()
  const first = await w.create()
  await w.until(first.id, (x) => x.shown === 'awake', 'awake')
  expect(w.overview.value.templates).toHaveLength(1)
  const { id } = await w.create({ environment: 'gone-since' })
  await w.until(id, (x) => x.shown === 'failed', 'failed')
  expect(w.overview.value.templates).toHaveLength(1)
  expect(w.fake.snapshots.size).toBe(1)
}, 30_000)

it('3: a Rebuild with no room deletes nothing and fails, saying why', async () => {
  const w = await world()
  const first = await w.create()
  await w.until(first.id, (x) => x.shown === 'awake', 'awake')
  const base = [...w.fake.snapshots.keys()][0]!
  w.fake.setMaxSnapshots(1)
  await w.fake.addSnapshot('someone-elses')
  const { id } = await w.daemon.dispatch<{ id: string }>(ACTIONS.rebuild, {})
  const m = await w.until(id, (x) => x.shown === 'failed', 'builder failed', 20_000)
  expect(m.error).toContain("the template wasn't saved: 1 snapshots are saved already, too few of them ones this would replace")
  expect(w.fake.snapshots.has(base)).toBe(true)
}, 40_000)

it('4: a Box that slept by its idle timer warns before deletion that its work wasn’t checked; Delete names what works there', async () => {
  const w = await world({ idleMs: 60_000 })
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  w.machines.show(m.link!, [working('t1')])
  let before = await w.daemon.call<Before>('cloud-machines.work', { id })
  expect(before).toMatchObject({ fresh: true, working: ['t1'], waiting: [] })
  w.machines.show(m.link!, [idle('t1')])
  w.machines.links.get(m.link!)!.enabled = false // as if the computer were away: nothing reconnects
  w.box(id).state = 'paused'
  await w.until(id, (x) => x.shown === 'asleep', 'slept by itself')
  w.box(id).expiresAt = new Date(Date.now() + 2 * 24 * 3600_000).toISOString()
  const warned = await w.until(id, (x) => x.warnings.some((s) => s.includes('deleted in 2 days')), 'warned')
  expect(warned.warnings.join()).toContain("wasn't checked before it slept")
  before = await w.daemon.call<Before>('cloud-machines.work', { id })
  expect(before.fresh).toBe(false)
}, 30_000)

it('5: a finished lane whose branch isn’t landed holds its machine up (whoever’s lead it is), then lets it sleep, saying so', async () => {
  const w = await world({ idleMs: 100, graceMs: 200, landingMs: 1_500 })
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  w.machines.answers['worktrees.status'] = () => ({ branch: 'superego/fix-dates', path: '/x', removed: false, merged: false, ahead: 1, changes: {} })
  const lane = testThread({ id: 'lane', title: 'Fix the dates', status: { state: 'idle' }, activeAt: 5, parentAt: { machine: 'another-computer', thread: 'lead' } })
  w.machines.show(m.link!, [lane])
  await wait(600)
  expect(w.machine(id)!.shown).toBe('awake')
  await expect(w.daemon.dispatch(ACTIONS.sleep, { id })).rejects.toThrow(/superego\/fix-dates\) waits to be landed/)
  const asleep = await w.until(id, (x) => x.shown === 'asleep', 'asleep once its time is up', 10_000)
  expect(asleep.warnings).toContain('A branch waits to be landed: superego/fix-dates')
}, 30_000)

it('6: says when nothing can run a model there', async () => {
  const w = await world()
  w.machines.answers['agent.models'] = () => ({ models: [] })
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  expect(m.warnings.join()).toMatch(/No model signed in there/)
}, 30_000)

it('8, 9, 10: a project named Superego, a failing pre-push hook and a token in its origin', async () => {
  const w = await world()
  const other = await repo({ 'README.md': '# superego fork', '.agents/setup': SETUP }, ['.agents/setup'])
  await git(other, 'checkout', '-q', '-b', 'mine')
  await git(other, 'remote', 'add', 'origin', 'https://x-access-token:ghs_SECRET123@github.com/me/superego.git')
  await mkdir(join(other, '.git', 'hooks'), { recursive: true })
  await writeFile(join(other, '.git', 'hooks', 'pre-push'), '#!/bin/sh\necho "lint failed" >&2\nexit 1\n', { mode: 0o755 })
  const project = await w.daemon.dispatch<{ id: string }>('project.create', { path: other, name: 'Superego' })
  const { id } = await w.create({ project: project.id })
  await w.until(id, (x) => x.shown === 'awake', 'awake')
  const home = w.box(id).home
  expect(await readFile(join(home, 'dev', 'superego', 'README.md'), 'utf8')).toBe('# superego fork')
  expect((await git(join(home, 'dev', 'superego'), 'branch', '--show-current')).stdout.trim()).toBe('mine')
  expect((await git(join(home, 'dev', 'superego'), 'remote', 'get-url', 'origin')).stdout.trim()).toBe('https://github.com/me/superego.git')
  expect(await readFile(join(home, 'superego.installed'), 'utf8')).toBe((await git(w.superegoRepo, 'rev-parse', 'HEAD')).stdout)
  expect(JSON.stringify([...w.fake.commands.values()].map((c) => c.argv))).not.toContain('ghs_SECRET123')
}, 30_000)

it('11: pins Cubicle’s ssh host key before connecting, and stops on a different one already there', async () => {
  const w = await world()
  const { id } = await w.create()
  await w.until(id, (x) => x.shown === 'awake', 'awake')
  expect(await readFile(w.knownHosts, 'utf8')).toBe(`ssh.cubicle.test ${HOST_KEY}\n`)
  const other = join(await mkdtemp(join(tmpdir(), 'cm-ssh-')), 'known_hosts')
  await writeFile(other, 'ssh.cubicle.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISomeoneElsesKey\n')
  const w2 = await world({ knownHosts: other })
  const second = await w2.create()
  const m = await w2.until(second.id, (x) => x.shown === 'failed', 'failed')
  expect(m.error).toContain('has a different key for ssh.cubicle.test than Cubicle gives')
  expect(await readFile(other, 'utf8')).toBe('ssh.cubicle.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISomeoneElsesKey\n')
  expect(w2.machines.links.size).toBe(0)
}, 40_000)

it('12: a Box that failed shows so with Retry, and a start Cubicle has no room for says that plainly', async () => {
  const w = await world({ idleMs: 200 })
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  w.machines.links.get(m.link!)!.enabled = false
  w.box(id).state = 'failed'
  w.box(id).failure = 'The guest shut down'
  const failed = await w.until(id, (x) => x.shown === 'failed', 'failed')
  expect(failed).toMatchObject({ retry: 'wake', warnings: ['The Box failed: The guest shut down'] })
  w.fake.fault({ route: 'start', status: 503, code: 'capacity' })
  await expect(w.daemon.dispatch(ACTIONS.wake, { id })).rejects.toThrow('Waking failed: Cubicle has no room for it right now: Retry in a few minutes')
  await w.daemon.dispatch(ACTIONS.wake, { id })
  await w.until(id, (x) => x.shown === 'awake', 'awake again')
}, 30_000)

it('13: a snapshot that stays pending is given up on, and someone logged in over ssh holds a Box up', async () => {
  const w = await world({ snapshotMs: 3_000, snapshotWaitMs: 300 })
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake', 20_000)
  expect(m.warnings.join()).toContain('Base template not saved: the snapshot was still pending after 0 minutes')
  await writeFile(join(w.box(id).home, 'who.txt'), 'mikker   pts/0   2026-12-23 01:00 (100.64.0.1)\n')
  w.machines.show(m.link!, [idle('t1')])
  await wait(800)
  await expect(w.daemon.dispatch(ACTIONS.sleep, { id })).rejects.toThrow('Not now: someone is logged in there over ssh')
}, 40_000)
