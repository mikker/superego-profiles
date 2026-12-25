// A thread started on a new VM (a place's `prepare` and `discard`), what the core asks of the machines it runs, and those
// made before it ran any: against a real daemon, the stand-in for Cubicle (with answers lost, and creates that land after
// everyone has given up) and the core's half as test-world.ts plays it. No Box left, none made twice, nothing said that
// a project's scripts printed.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ACTIONS, KEY, LABEL, RECORD_LABEL } from './shared.ts'
import { fakeJob, git, SETUP, world, type World } from './test-world.ts'

const at = async (dir: string, ...args: string[]) => (await git(dir, ...args)).stdout.trim()
const creates = (w: World) => w.fake.seen.filter((s) => s.method === 'POST' && s.path === '/v1/boxes')
const ready = (w: World) => w.daemon.until(() => Boolean(w.machines.state.owner), 'the core told how they are run')

it('makes a VM ready for a thread: its own branch at the commit it was started from, wherever the folder is by then, added for it alone', async () => {
  const w = await world()
  await ready(w)
  const start = await w.start('a1')
  // Accepted; then the folder goes to another branch, with another commit, before anything is pushed.
  await git(w.app, 'checkout', '-q', '-b', 'elsewhere')
  await writeFile(join(w.app, 'later.txt'), 'not for it')
  await git(w.app, 'add', '.')
  await git(w.app, 'commit', '-qm', 'later')
  const { job, said } = fakeJob(start.id)
  const { machine, cwd } = await w.engine().prepare('cubicle', start, { size: 'small', environment: 'app' }, job)
  const box = [...w.fake.boxes.values()][0]!
  expect(cwd).toBe(join(box.home, 'dev', 'acme-app'))
  expect(await at(cwd, 'branch', '--show-current')).toBe('superego/fix-the-dates-a1')
  expect(await at(cwd, 'rev-parse', 'HEAD')).toBe(start.from!.commit)
  expect(await at(cwd, 'rev-parse', 'main')).toBe(start.from!.commit)
  expect(await at(cwd, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main\nrefs/heads/superego/fix-the-dates-a1')
  expect(w.machines.links.get(machine)).toMatchObject({ label: 'Fix the dates', thread: start.id, owner: 'cloud-machines', kind: { icon: 'cloud', detail: 'Cubicle', noun: 'VM' } })
  expect(box.name).toMatch(/^fix-the-dates-/)
  expect(said.steps).toEqual(expect.arrayContaining(['Creating the Box', 'Running .agents/setup', 'Starting Superego']))
  expect(said.log).toContain('Writing the injected Rails master key')
  // The core asked how it stands before its id was written down here, and was answered.
  expect(w.machines.links.get(machine)!.state).toBe('connected')
  // Asked again (a restart after it was ready): the same one, at once.
  expect(await w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)).toEqual({ machine, cwd })
  expect(creates(w)).toHaveLength(1)
}, 60_000)

it('starts from a project’s template made on another branch, and has none of that branch, nor of the thread it was made for', async () => {
  const w = await world()
  await ready(w)
  await git(w.app, 'checkout', '-q', '-b', 'other')
  await writeFile(join(w.app, 'other.txt'), 'only on other')
  await git(w.app, 'add', '.')
  await git(w.app, 'commit', '-qm', 'other')
  const first = await w.start('t1', 'First')
  await w.engine().prepare('cubicle', first, { size: 'small', environment: 'app', saveTemplate: true }, fakeJob(first.id).job)
  expect(w.overview.value.templates.map((t) => t.kind).sort()).toEqual(['base', 'project'])
  await git(w.app, 'checkout', '-q', 'main')
  const second = await w.start('t2', 'Second')
  const { cwd } = await w.engine().prepare('cubicle', second, { size: 'small', environment: 'app' }, fakeJob(second.id).job)
  expect(w.machine(w.engine().kept().machines[1]!.id)!.steps.find((s) => s.step === 'box')?.note).toBe('from the project template')
  expect(await at(cwd, 'for-each-ref', '--format=%(refname) %(objectname)')).toBe(`refs/heads/main ${second.from!.commit}\nrefs/heads/superego/second-t2 ${second.from!.commit}`)
  await expect(readFile(join(cwd, 'other.txt'))).rejects.toThrow()
  expect(await at(cwd, 'status', '--porcelain')).toBe('')
}, 60_000)

it('a create whose answer is lost fails the start; tried again, it takes up the Box there is', async () => {
  const w = await world()
  await ready(w)
  const start = await w.start('l1')
  w.fake.lose('create', 30)
  await expect(w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)).rejects.toThrow('Creating the Box failed: Cubicle create Box: no answer')
  const { machine } = await w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)
  expect(machine).toBeTruthy()
  expect(w.fake.boxes.size).toBe(1)
  expect(new Set(creates(w).map((s) => s.key)).size).toBe(1)
}, 60_000)

it('a start given up while its create’s answer is lost, and the Box lands after: found by asking again, and deleted', async () => {
  const w = await world()
  await ready(w)
  const start = await w.start('c1')
  w.fake.lose('create', 400)
  await expect(w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)).rejects.toThrow(/no answer/)
  expect(w.fake.boxes.size).toBe(0)
  await w.engine().discard('cubicle', start.id)
  await new Promise((r) => setTimeout(r, 600))
  expect(w.fake.boxes.size).toBe(0)
  expect(w.engine().kept().machines).toEqual([])
  // Again, and for one never begun: nothing to do.
  await w.engine().discard('cubicle', start.id)
  await w.engine().discard('cubicle', 'start.never')
}, 60_000)

it('a failed start nobody answers: the Box that lands after is found, stopped and written down; Try again takes it up', async () => {
  const w = await world()
  await ready(w)
  const start = await w.start('q1')
  w.fake.lose('create', 500)
  await expect(w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)).rejects.toThrow(/no answer/)
  await w.daemon.until(() => [...w.fake.boxes.values()][0]?.state === 'paused', 'stopped')
  expect(w.engine().kept().machines[0]!.boxId).toBe([...w.fake.boxes.values()][0]!.id)
  await w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)
  expect(w.fake.boxes.size).toBe(1)
  // One whose pause failed as it did is stopped later all the same.
  const other = await w.start('q2')
  w.fake.scripts['claim.sh'] = () => 1
  w.fake.fault({ route: 'pause', status: 500, code: 'internal' })
  await expect(w.engine().prepare('cubicle', other, { size: 'small' }, fakeJob(other.id).job)).rejects.toThrow(/Claiming it failed/)
  await w.daemon.until(() => [...w.fake.boxes.values()][1]?.state === 'paused', 'stopped too')
}, 60_000)

it('a start given up isn’t over while it can’t be known whether a Box was made: its record stays, and it’s asked again', async () => {
  const w = await world()
  await ready(w)
  const start = await w.start('u1')
  w.fake.lose('create', 4_000)
  await expect(w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)).rejects.toThrow(/no answer/)
  // Refused now says nothing of what the first came to.
  w.fake.state.refuseReplay = { status: 402, code: 'billing_required' }
  await expect(w.engine().discard('cubicle', start.id)).rejects.toThrow("it isn't known yet whether Cubicle made a Box for it: Cubicle needs a payment method")
  expect(w.engine().kept().machines).toHaveLength(1)
  await w.daemon.restart()
  await w.daemon.until(() => Boolean(w.handle.engine?.started()), 'engine back')
  expect(w.engine().kept().machines[0]!.creating).toBeTruthy()
  delete w.fake.state.refuseReplay
  await w.engine().discard('cubicle', start.id)
  expect(w.fake.boxes.size).toBe(0)
  expect(w.engine().kept().machines).toEqual([])
}, 60_000)

it('a start tried again after its VM was deleted gets another: no key of the first one’s is asked with again', async () => {
  const w = await world()
  await ready(w)
  const start = await w.start('k1')
  const first = await w.engine().prepare('cubicle', start, { size: 'small', environment: 'app' }, fakeJob(start.id).job)
  await w.machines.core.delete(first.machine)
  await w.engine().discard('cubicle', start.id)
  expect(w.fake.boxes.size).toBe(0)
  const second = await w.engine().prepare('cubicle', start, { size: 'small', environment: 'app' }, fakeJob(start.id).job)
  expect(second.machine).not.toBe(first.machine)
  expect(w.fake.boxes.size).toBe(1)
  // Its setup ran on it: not taken for the first one's.
  expect((await readFile(join(second.cwd, '..', '..', 'setup.runs'), 'utf8')).trim().split('\n')).toHaveLength(1)
}, 60_000)

it('given up while Cubicle still stores the template saved from it: stopped, and asked again until it can be deleted', async () => {
  const w = await world({ uploadMs: 600_000 })
  await ready(w)
  const release = w.fake.hold('setup.sh')
  const start = await w.start('p1')
  const { job, cancel } = fakeJob(start.id)
  const made = w.engine().prepare('cubicle', start, { size: 'small' }, job)
  made.catch(() => {})
  await w.daemon.until(() => [...w.fake.commands.values()].some((c) => c.argv[3] === 'setup.sh'), 'setup under way')
  cancel()
  release()
  const given = w.engine().discard('cubicle', start.id)
  await w.daemon.until(() => [...w.fake.boxes.values()][0]?.state === 'paused', 'stopped meanwhile')
  w.fake.uploaded()
  await given
  expect(w.fake.boxes.size).toBe(0)
  expect(w.overview.value.templates).toHaveLength(1)
}, 60_000)

it('given up in the middle, it stops, and all of it goes: a lost answer to the delete is asked again', async () => {
  const w = await world()
  await ready(w)
  const release = w.fake.hold('setup.sh')
  const start = await w.start('g1')
  const { job, cancel } = fakeJob(start.id)
  const made = w.engine().prepare('cubicle', start, { size: 'small' }, job)
  made.catch(() => {})
  await w.daemon.until(() => [...w.fake.commands.values()].some((c) => c.argv[3] === 'setup.sh'), 'setup under way')
  cancel()
  await expect(made).rejects.toThrow('given up')
  release()
  w.fake.lose('delete')
  await expect(w.engine().discard('cubicle', start.id)).rejects.toThrow(/no answer/)
  await w.engine().discard('cubicle', start.id)
  expect(w.fake.boxes.size).toBe(0)
  expect(w.engine().kept().machines).toEqual([])
  expect(w.machines.links.size).toBe(0)
}, 60_000)

it('a failed step is said by its name and exit code, never what it printed; its Box pauses; Try again goes on from there', async () => {
  const SECRET = 'sk-printed-by-the-installer'
  let failing = true
  const w = await world({ scripts: { 'claim.sh': async (box, _a, say) => {
    if (failing) { say(`${SECRET}\n`); return 3 }
    await mkdir(join(box.home, '.superego-cloud'), { recursive: true })
    await writeFile(join(box.home, '.superego-cloud', 'box'), box.id)
    return 0
  } } })
  await ready(w)
  const errors = vi.spyOn(console, 'error')
  await writeFile(join(w.app, '.agents', 'setup'), `${SETUP}echo "$RAILS_MASTER_KEY"\nexit 4\n`, { mode: 0o755 })
  await git(w.app, 'commit', '-qam', 'setup says its key')
  const start = await w.start('f1')
  const first = fakeJob(start.id)
  const error = await w.engine().prepare('cubicle', start, { size: 'small', environment: 'app', saveTemplate: true }, first.job).catch((e: Error) => e) as Error
  expect(error.message).toBe('Claiming it failed: claim.sh exited 3')
  expect([...w.fake.boxes.values()].map((b) => b.state)).toEqual(['paused'])
  failing = false
  const second = fakeJob(start.id)
  await w.engine().prepare('cubicle', start, { size: 'small', environment: 'app', saveTemplate: true }, second.job)
  expect(w.fake.boxes.size).toBe(1)
  expect(second.said.steps[0]).toBe('Claiming it')
  // Setup failed there, said by its code; what it printed is in its log alone, and its disk is no template.
  const said = JSON.stringify([error.message, first.said.steps, second.said.steps, w.overview.seen, errors.mock.calls, w.engine().kept()])
  expect(said).toContain('.agents/setup exited 4')
  expect(said).not.toContain(SECRET)
  expect(said).not.toContain('rails-master-key')
  expect(second.said.log).toContain('rails-master-key')
  expect(w.overview.value.templates.map((t) => t.kind)).toEqual(['base'])
}, 60_000)

it('fails a start whose setup moved the checkout off its branch', async () => {
  const w = await world()
  await ready(w)
  await writeFile(join(w.app, '.agents', 'setup'), '#!/usr/bin/env bash\ngit checkout -q -b wandered\n', { mode: 0o755 })
  await git(w.app, 'commit', '-qam', 'wanders')
  const start = await w.start('w1')
  await expect(w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)).rejects.toThrow(/the checkout is no longer on superego\/fix-the-dates-w1 at [0-9a-f]{7}: .agents\/setup moved it/)
  expect(w.machines.links.size).toBe(0)
}, 60_000)

it('goes on after the daemon stopped midway as it’s asked for again, and makes another when its Box was deleted meanwhile', async () => {
  const w = await world()
  await ready(w)
  const release = w.fake.hold('setup.sh')
  const start = await w.start('r1')
  w.engine().prepare('cubicle', start, { size: 'small', environment: 'app' }, fakeJob(start.id).job).catch(() => {})
  await w.daemon.until(() => [...w.fake.commands.values()].some((c) => c.argv[3] === 'setup.sh'), 'setup under way')
  await w.daemon.restart()
  await w.daemon.until(() => Boolean(w.handle.engine?.started()) && w.machines.state.owned === 2, 'engine back')
  release()
  const before = await w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)
  expect(w.fake.boxes.size).toBe(1)
  expect((await readFile(join(before.cwd, '..', '..', 'setup.runs'), 'utf8')).trim().split('\n')).toHaveLength(1)
  // Deleted at Cubicle before its thread began: the core takes it off its list, and Try again makes another.
  const box = [...w.fake.boxes.values()][0]!
  w.fake.boxes.delete(box.id)
  await w.machines.core.look(before.machine)
  expect(w.machines.links.size).toBe(0)
  const after = await w.engine().prepare('cubicle', start, { size: 'small', environment: 'app' }, fakeJob(start.id).job)
  expect(after.machine).not.toBe(before.machine)
  expect([...w.fake.boxes.values()].map((b) => b.labels[RECORD_LABEL])).toEqual([box.labels[RECORD_LABEL]])
}, 60_000)

it('a look that finds a Box gone doesn’t forget a machine being made again meanwhile', async () => {
  const w = await world()
  await ready(w)
  const start = await w.start('g1')
  const before = await w.engine().prepare('cubicle', start, { size: 'small', environment: 'app' }, fakeJob(start.id).job)
  const box = [...w.fake.boxes.values()][0]!
  // The look's own asking after it, held until it's being made again.
  let asked = 0
  let answer!: () => void
  const held = new Promise<void>((resolve) => { answer = resolve })
  w.fake.boxes.delete(box.id)
  await w.machines.core.look(before.machine)
  w.fake.state.slow = async (method, path) => { if (method === 'GET' && path === `/v1/boxes/${box.id}` && asked++ === 0) await held }
  await w.daemon.until(() => asked > 0, 'the look asking')
  const release = w.fake.hold('setup.sh')
  const again = w.engine().prepare('cubicle', start, { size: 'small', environment: 'app' }, fakeJob(start.id).job)
  await w.daemon.until(() => w.fake.boxes.size === 1, 'another Box')
  answer()
  await new Promise((resolve) => setTimeout(resolve, 300))
  release()
  expect((await again).machine).not.toBe(before.machine)
}, 60_000)

it('takes up a machine added just before the daemon stopped, rather than add it twice', async () => {
  const w = await world()
  await ready(w)
  const start = await w.start('d1')
  const { machine } = await w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)
  // As if its id was never written down.
  const rec = w.engine().kept().machines[0]!
  delete rec.link
  rec.phase = 'creating'
  rec.step = 'add'
  expect((await w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)).machine).toBe(machine)
  expect(w.machines.links.size).toBe(1)
}, 60_000)

it('says how one stands: gone only when that’s certain, never because the key is another account’s; and does twice what’s done once', async () => {
  const w = await world()
  await ready(w)
  const start = await w.start('s1')
  const { machine } = await w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)
  const { owner } = w.engine()
  const box = [...w.fake.boxes.values()][0]!
  expect(await owner.look(machine)).toBe('running')
  w.fake.lose('pause')
  await expect(owner.stop(machine)).rejects.toThrow(/no answer/)
  await owner.stop(machine)
  await owner.stop(machine)
  expect(await owner.look(machine)).toBe('stopped')
  await owner.start(machine)
  await owner.start(machine)
  expect(box.state).toBe('running')
  // Its memory not saved, it runs on: not said to have stopped.
  w.fake.fault({ route: 'pause', status: 409, code: 'conflict', message: 'Memory save failed' })
  await expect(owner.stop(machine)).rejects.toThrow(/Memory save failed/)
  w.fake.setAccount('org-2')
  await expect(owner.look(machine)).rejects.toThrow("Cubicle doesn't show its Box to this API key: it's for another organization")
  await expect(owner.delete(machine)).rejects.toThrow()
  expect(w.engine().kept().machines).toHaveLength(1)
  w.fake.setAccount('org-1')
  const given = new AbortController()
  given.abort(new Error('too long'))
  await expect(owner.look(machine, { signal: given.signal })).rejects.toThrow('too long')
  w.fake.lose('delete')
  await expect(owner.delete(machine)).rejects.toThrow(/no answer/)
  await owner.delete(machine)
  await owner.delete(machine)
  expect(w.fake.boxes.size).toBe(0)
  expect(w.engine().kept().machines).toEqual([])
}, 60_000)

it('stops and shows a Box with its label that it has no record of, for the user to delete; another’s is left alone', async () => {
  const w = await world()
  await ready(w)
  const start = await w.start('b1')
  await w.engine().prepare('cubicle', start, { size: 'small' }, fakeJob(start.id).job)
  const mine = [...w.fake.boxes.values()][0]!.labels[LABEL]!
  const lost = await w.fake.addBox({ name: 'lost-one', labels: { [LABEL]: mine, [RECORD_LABEL]: 'cm-forgotten' } })
  const theirs = await w.fake.addBox({ name: 'superego-trial' })
  await w.overview.until((o) => o.left?.[0]?.name === 'lost-one' && !o.left[0].running, 'shown, and stopped')
  expect(lost.state).toBe('paused')
  expect(theirs.state).toBe('running')
  await expect(w.daemon.dispatch(ACTIONS.removeLeft, { box: theirs.id })).rejects.toThrow(/No such Box/)
  await w.daemon.dispatch(ACTIONS.removeLeft, { box: lost.id })
  expect([...w.fake.boxes.values()].map((b) => b.name)).toEqual([expect.stringMatching(/^fix-the-dates/), 'superego-trial'])
  expect(w.overview.value.left).toBeUndefined()
}, 60_000)

it('takes over the machines it added before the core ran them, each only if its Box carries its label; and waits while that can’t be checked', async () => {
  const w = await world()
  await ready(w)
  const [one, two] = [await w.create(), await w.create()]
  for (const { id } of [one, two]) await w.until(id, (m) => m.shown === 'awake', 'awake')
  // As they were: lines of machines.json, nobody's own.
  for (const l of w.machines.links.values()) { delete l.owner; delete l.kind }
  const link = (id: string) => w.rec(id).link!
  w.box(two.id).labels = {}
  w.machines.claims.length = 0
  delete w.machines.state.owner
  w.fake.state.down = true
  await w.daemon.restart()
  await w.overview.until((o) => Boolean(o?.problem?.includes('taken over yet')), 'said while Cubicle is away')
  expect(w.machines.state.owner).toBeUndefined()
  w.fake.state.down = false
  await w.daemon.until(() => Boolean(w.machines.state.owner), 'owned once it answers')
  expect(w.machines.claims).toEqual([{ id: link(one.id), target: w.rec(one.id).target }])
  expect(w.machines.links.get(link(one.id))).toMatchObject({ owner: 'cloud-machines', kind: { noun: 'VM' } })
  expect(w.machines.links.get(link(two.id))!.owner).toBeUndefined()
  await w.until(two.id, (m) => m.warnings.join().includes("isn't taken over"), 'said of the other')
}, 60_000)

it('offers itself once there’s a key, in a repository with a commit, and says what a thread there starts from', async () => {
  const w = await world()
  await ready(w)
  const place = w.handle.place!
  expect(place).toMatchObject({ id: 'cloud-machines.cubicle', label: 'New cloud VM', kind: { icon: 'cloud', detail: 'Cubicle' } })
  expect(await place.offer({ cwd: w.app })).toBe(true)
  expect(await place.offer({ cwd: '/' })).toEqual({ unavailable: 'Needs a git repository with a commit' })
  expect(await place.describe({ cwd: w.app })).toEqual({ note: 'main as it is on this computer', models: { env: ['RAILS_MASTER_KEY'], about: 'Key from the app environment' } })
  await writeFile(join(w.app, 'new.txt'), 'x')
  await writeFile(join(w.app, 'README.md'), 'y')
  expect(await place.describe({ cwd: w.app })).toMatchObject({ note: 'main as it is on this computer · 2 uncommitted files stay here' })
  await w.daemon.setSecret(KEY.cubicle, null)
  expect(await place.offer({ cwd: w.app })).toBeUndefined()
}, 60_000)
