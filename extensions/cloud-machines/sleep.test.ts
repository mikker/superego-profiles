// cloud-machines asleep and awake, against a real daemon and the stand-ins of test-world.ts: keep-awake while agents
// work, never sleeping while one works or waits on you, finished lanes, the deletion warning, and templates rebuilt
// or not saved. (Apart from daemon.test.ts so each file stays well inside the runner's minute.)
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { testThread } from 'superego/testing'
import { ACTIONS, LABEL } from './shared.ts'
import { API_KEY, everythingSaid, flags, git, idle, MASTER_KEY, SETUP, sh, working, world } from './test-world.ts'

it('keeps a Box awake while its agents work, never sleeps it while one works or waits on you, sleeps it once idle, and wakes it', async () => {
  const w = await world({ idleMs: 400 })
  const { id } = await w.create()
  const m = await w.until(id, (m) => m.shown === 'awake', 'awake')
  const box = [...w.fake.boxes.values()][0]!
  const link = m.link!
  await writeFile(join(box.home, 'threads.json'), JSON.stringify([{ id: 't1', status: { state: 'working' } }]))
  w.machines.show(link, [working('t1')])
  await w.daemon.until(() => w.fake.commandsOf(box.id).some((c) => c.argv[3] === 'keep-awake.sh' && c.state === 'running'), 'keep-awake running')
  await expect(w.daemon.dispatch(ACTIONS.sleep, { id })).rejects.toThrow(/Not now: a thread there is working/)
  await new Promise((r) => setTimeout(r, 900))
  expect(w.machines.links.get(link)!.state).toBe('connected')
  expect(box.state).toBe('running')
  // Waiting on you: not working, and still not let sleep.
  await writeFile(join(box.home, 'threads.json'), '[]')
  w.machines.show(link, [testThread({ id: 't1', status: { state: 'blocked', msg: 'Which one?' } })])
  await w.daemon.until(() => !w.fake.commandsOf(box.id).some((c) => c.argv[3] === 'keep-awake.sh' && c.state === 'running'), 'keep-awake ended', 10_000)
  await new Promise((r) => setTimeout(r, 900))
  expect(w.machines.links.get(link)!.state).toBe('connected')
  await expect(w.daemon.dispatch(ACTIONS.sleep, { id })).rejects.toThrow(/waits on you/)
  // A snoozed thread working (out of the list the watch follows): the core looks at those too, and refuses.
  w.machines.show(link, [idle('t1')])
  flags.snoozedWorking = true
  await expect(w.daemon.dispatch(ACTIONS.sleep, { id })).rejects.toThrow(/Not now: a thread is working there/)
  flags.snoozedWorking = false
  // Answered and done: the core is asked to put it to sleep, its work noted first.
  const asleep = await w.until(id, (m) => m.shown === 'asleep', 'asleep', 10_000)
  expect(w.machines.links.get(link)!.state).toBe('asleep')
  expect(box.state).toBe('paused')
  expect(asleep.work).toMatchObject({ branches: [], dirty: [] })
  expect(asleep.workFresh).toBe(true)
  // A start and stop in between, nothing linked to it: what was read of its work still stands.
  await w.machines.core.refresh(link)
  expect(w.machine(id)!.workFresh).toBe(true)
  // Woken by the core: started, .agents/resume run. One waits on you: it isn't idle again before it's looked at, however slow this is.
  w.machines.show(link, [testThread({ id: 't1', status: { state: 'blocked', msg: 'Which one?' } })])
  await w.machines.core.wake(link)
  await w.until(id, (m) => m.shown === 'awake', 'awake again')
  expect(box.state).toBe('running')
  expect(w.machines.links.get(link)!.state).toBe('connected')
  expect((await w.daemon.call<{ text: string }>('cloud-machines.log', { id, kind: 'resume' })).text).toContain('resumed')
}, 60_000)

it('never loses a lane that finished while nobody looked: the machine stays up until its lead has had a grace period to read it', async () => {
  const w = await world({ idleMs: 200, graceMs: 1_500 })
  const { id } = await w.create()
  const m = await w.until(id, (m) => m.shown === 'awake', 'awake')
  const box = [...w.fake.boxes.values()][0]!
  const machineId = box.labels[LABEL]!
  const lane = (state: 'working' | 'idle', activeAt: number) => testThread({ id: 'lane', title: 'Fix the dates', status: { state }, activeAt, parentAt: { machine: machineId, thread: 'lead-1' } })
  w.machines.show(m.link!, [lane('working', 1)])
  // It finishes, and the machine is idle: not put to sleep before the grace.
  w.machines.show(m.link!, [lane('idle', 2)])
  await new Promise((r) => setTimeout(r, 700))
  expect(w.machines.links.get(m.link!)!.state).toBe('connected')
  await expect(w.daemon.dispatch(ACTIONS.sleep, { id })).rejects.toThrow(/a lane there finished/)
  // Grace over: it sleeps.
  await w.until(id, (x) => x.shown === 'asleep', 'asleep after grace', 10_000)
  expect(w.machines.links.get(m.link!)!.state).toBe('asleep')
}, 60_000)

it('takes back keep-awake after a restart rather than starting a second, and starts another once one ended while work goes on', async () => {
  const w = await world()
  const { id } = await w.create()
  const m = await w.until(id, (m) => m.shown === 'awake', 'awake')
  const box = [...w.fake.boxes.values()][0]!
  await writeFile(join(box.home, 'threads.json'), JSON.stringify([{ id: 't1', status: { state: 'working' } }]))
  w.machines.show(m.link!, [working('t1')])
  const keepAwake = () => w.fake.commandsOf(box.id).filter((c) => c.argv[3] === 'keep-awake.sh')
  await w.daemon.until(() => keepAwake().length === 1, 'keep-awake')
  await w.daemon.restart()
  await w.daemon.until(() => Boolean(w.handle.engine?.started()), 'engine back')
  w.machines.show(m.link!, [working('t1')])
  await new Promise((r) => setTimeout(r, 500))
  expect(keepAwake()).toHaveLength(1)
  // It hit its limit (cancelled here) while the thread still works: started again.
  w.fake.limit(keepAwake()[0]!.id)
  await w.daemon.until(() => keepAwake().length === 2, 'started again', 10_000)
}, 60_000)

it('warns before a sleeping Box with unlanded work is deleted by the provider', async () => {
  const w = await world({ idleMs: 200 })
  const { id } = await w.create()
  const m = await w.until(id, (m) => m.shown === 'awake', 'awake')
  const box = [...w.fake.boxes.values()][0]!
  // A thread's own (a kept one is started before it's deleted).
  w.machines.links.get(m.link!)!.thread = '12'
  await git(join(box.home, 'dev', 'acme-app'), 'checkout', '-q', '-b', 'lane-work')
  await writeFile(join(box.home, 'dev', 'acme-app', 'new.txt'), 'x')
  await git(join(box.home, 'dev', 'acme-app'), 'add', '.')
  await git(join(box.home, 'dev', 'acme-app'), 'commit', '-qm', 'lane work')
  await git(join(box.home, 'dev', 'acme-app'), 'checkout', '-q', 'main')
  w.machines.show(m.link!, [idle('t1')])
  await w.until(id, (x) => x.shown === 'asleep', 'asleep', 10_000)
  // Its pause says when it's deleted, too: after that, sooner.
  await w.daemon.until(() => box.state === 'paused', 'paused')
  box.expiresAt = new Date(Date.now() + 2 * 24 * 3600_000).toISOString()
  const warned = await w.until(id, (x) => x.warnings.some((s) => s.includes('deleted in 2 days')), 'warned')
  expect(warned.warnings.join()).toContain('1 unlanded branch')
  expect(warned.work?.branches).toEqual(['lane-work'])
}, 60_000)

it('rebuilds a template on a builder Box it deletes after, replacing only its own, and refuses a project that didn’t choose templates', async () => {
  const w = await world()
  await expect(w.daemon.dispatch(ACTIONS.rebuild, { project: w.project.id })).rejects.toThrow(/doesn’t save a template/)
  const { id } = await w.create({ saveTemplate: true })
  await w.until(id, (m) => m.shown === 'awake', 'awake')
  const before = new Map([...w.fake.snapshots.values()].map((s) => [s.name.startsWith('sgcm-base') ? 'base' : 'project', s.id]))
  const theirs = await w.fake.addSnapshot('theirs')
  expect(w.fake.snapshots.size).toBe(3)

  const project = await w.daemon.dispatch<{ id: string }>(ACTIONS.rebuild, { project: w.project.id })
  const building = await w.until(project.id, (m) => m.template === true, 'building')
  expect(building.size).toBe('small')
  await w.overview.until((o) => !o.machines.some((m) => m.id === project.id), 'builder gone', 20_000)
  expect(w.fake.boxes.size).toBe(1)
  expect(w.fake.snapshots.has(theirs)).toBe(true)
  expect(w.fake.snapshots.has(before.get('base')!)).toBe(true)
  expect(w.fake.snapshots.has(before.get('project')!)).toBe(false)
  expect(w.fake.snapshots.size).toBe(3)

  const base = await w.daemon.dispatch<{ id: string }>(ACTIONS.rebuild, {})
  await w.overview.until((o) => !o.machines.some((m) => m.id === base.id), 'base builder gone', 20_000)
  expect(w.fake.snapshots.has(theirs)).toBe(true)
  expect(w.fake.snapshots.has(before.get('base')!)).toBe(false)
  expect([...w.fake.snapshots.values()].filter((s) => s.name.startsWith('sgcm-base'))).toHaveLength(1)
  expect(w.fake.boxes.size).toBe(1)
}, 60_000)

it('says plainly that a template wasn’t saved when the account’s snapshots are all another’s', async () => {
  const w = await world()
  for (const name of ['theirs-1', 'theirs-2', 'theirs-3']) await w.fake.addSnapshot(name)
  const { id } = await w.create({ saveTemplate: true })
  const m = await w.until(id, (m) => m.shown === 'awake', 'awake')
  expect(m.warnings).toEqual([
    'Base template not saved: 3 snapshots are saved already, none of them one this would replace',
    'Project template not saved: 3 snapshots are saved already, none of them one this would replace',
  ])
  expect([...w.fake.snapshots.values()].map((s) => s.name)).toEqual(['theirs-1', 'theirs-2', 'theirs-3'])
}, 60_000)
