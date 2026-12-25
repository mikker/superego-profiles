// Machines and creations of the version before this one, taken up by it: a creation goes on at the step it was at, by
// name, whatever steps there are now; and a machine that's been used is never deleted without what it has coming home,
// so not while it isn't taken over.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ACTIONS } from './shared.ts'
import { at, git, world, type World } from './test-world.ts'

/** The steps as they were, a record's `next` one of their places. */
const OLD = ['box', 'claim', 'tools', 'superego', 'base-template', 'checkout', 'setup', 'project-template', 'daemon', 'resume', 'discard']

/** The engine's state as the version before left it: `edit` its records, stopped meanwhile. */
async function before(w: World, edit: (rec: any) => void) {
  const file = join(w.daemon.dataDir, 'extensions', 'cloud-machines', 'state.json')
  await w.daemon.restart({ whileStopped: async () => {
    const kept = JSON.parse(await readFile(file, 'utf8'))
    for (const rec of kept.machines) { edit(rec); delete rec.step; delete rec.provider; delete rec.given; delete rec.account }
    await writeFile(file, JSON.stringify(kept))
  } })
}

it('14: goes on with a creation at the step it was at, and a failed one can be retried from there', async () => {
  const ran: string[] = []
  const w = await world({ scripts: { 'activate.sh': () => { ran.push('activate'); return 0 } } })
  const { id } = await w.create()
  await w.until(id, (m) => m.shown === 'awake', 'awake')
  const commit = await at(w.app, 'rev-parse', 'HEAD')
  await git(w.app, 'commit', '-q', '--allow-empty', '-m', 'later')
  ran.length = 0
  const resumes = () => w.fake.commandsOf(w.box(id).id).filter((c) => c.argv[3] === 'resume.sh').length
  const resumed = resumes()
  await before(w, (rec) => { rec.phase = 'creating'; rec.next = OLD.indexOf('resume'); rec.checkout = commit; rec.branch = 'main' })
  await w.until(id, (m) => m.shown === 'awake', 'awake again', 40_000)
  expect(ran).toEqual([])
  expect(resumes()).toBe(resumed + 1)
  expect(w.rec(id).given).toMatchObject({ commit, base: 'main' })
  expect(w.machines.links.size).toBe(1)

  // One that failed before its checkout was pushed: what it's to have is what the folder has now.
  w.fake.scripts['checkout.sh'] = () => 1
  const other = await w.create()
  await w.until(other.id, (m) => m.shown === 'failed', 'failed')
  delete w.fake.scripts['checkout.sh']
  await before(w, (rec) => { if (rec.id === other.id) rec.next = OLD.indexOf('checkout'); else rec.next = OLD.length })
  await w.until(other.id, (m) => m.shown === 'failed', 'failed still')
  await w.daemon.dispatch(ACTIONS.retry, { id: other.id })
  await w.until(other.id, (m) => m.shown === 'awake', 'awake', 40_000)
}, 120_000)

it('13: a machine that isn’t taken over yet can’t be deleted the old way, and says why; one that never got anywhere can', async () => {
  const w = await world()
  const { id } = await w.create()
  await w.until(id, (m) => m.shown === 'awake', 'awake')
  expect(w.machine(id)!.removable).toBeUndefined()
  for (const l of w.machines.links.values()) { delete l.owner; delete l.kind }
  delete w.machines.state.owner
  w.fake.state.down = true
  await w.daemon.restart()
  await w.overview.until((o) => Boolean(o?.problem?.includes('taken over yet')), 'said')
  expect(w.machine(id)!.removable).toBeUndefined()
  await expect(w.daemon.dispatch(ACTIONS.remove, { id })).rejects.toThrow(/isn't taken over yet/)
  w.fake.state.down = false
  // Refused for good (its label is gone): still not deleted without what it has.
  w.box(id).labels = {}
  await w.until(id, (m) => m.warnings.join().includes("isn't taken over"), 'refused')
  await expect(w.daemon.dispatch(ACTIONS.remove, { id })).rejects.toThrow(/isn't taken over/)
  expect(w.fake.boxes.size).toBe(1)
  // Its Box gone at Cubicle, for certain, there's nothing left to bring: its line and its record go.
  w.fake.boxes.clear()
  await w.daemon.dispatch(ACTIONS.remove, { id })
  expect(w.machines.links.size).toBe(0)
  w.fake.scripts['claim.sh'] = () => 1
  const failed = await w.create()
  await w.until(failed.id, (m) => m.shown === 'failed' && m.removable === true, 'failed')
  await w.daemon.dispatch(ACTIONS.remove, { id: failed.id })
  expect(w.fake.boxes.size).toBe(0)
}, 120_000)
