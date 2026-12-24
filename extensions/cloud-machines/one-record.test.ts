// No one machine's record stops the rest: whatever is wrong with it, as the extension starts, says how its machines are
// run, and looks at them now and again. Three machines each time, one of them broken in one way: the other two are
// watched, looked at and let sleep, and what's wrong with the third is said on its row.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { idle, world, type World } from './test-world.ts'

const DAY = 24 * 3600_000
type Kept = { machines: any[]; templates: any[] }
const stateOf = (w: World) => join(w.daemon.dataDir, 'extensions', 'cloud-machines', 'state.json')

/** Three machines, kept and up; then the daemon stopped, `edit` its state, and started again with what's broken. */
async function three(edit: (kept: Kept, w: World, links: string[]) => void | Promise<void>, options: Parameters<typeof world>[0] = {}) {
  const w = await world({ idleMs: 700, ...options })
  const ids: string[] = []
  // Asleep by themselves they'd be no test: at work until it starts again.
  for (const _ of [0, 1, 2]) {
    const { id } = await w.create()
    ids.push(id)
    await w.until(id, (m) => m.shown === 'awake', 'awake')
  }
  const links = ids.map((id) => w.rec(id).link!)
  await w.daemon.restart({ whileStopped: async () => {
    const kept = JSON.parse(await readFile(stateOf(w), 'utf8')) as Kept
    await edit(kept, w, links)
    await writeFile(stateOf(w), JSON.stringify(kept))
  } })
  return { w, ids, links }
}

/** The others go on: what Cubicle says of them is heard (a tick), their threads are watched, and idle, they sleep. */
async function goOn(w: World, ids: string[], links: string[], skip = 0) {
  for (const [i, id] of ids.entries()) {
    if (i === skip) continue
    const at = new Date(Date.now() + 9 * DAY).toISOString()
    w.box(id).expiresAt = at
    await w.until(id, (m) => m.expiresAt === Date.parse(at), `machine ${i} looked at`, 8_000)
    await w.daemon.until(() => w.machines.watched(links[i]!), `machine ${i} watched`, 8_000)
    w.machines.show(links[i]!, [idle('t1')])
    await w.until(id, (m) => m.shown === 'asleep', `machine ${i} asleep`, 8_000)
  }
}

it('a machine found gone just before the daemon stopped: the rest go on, and its record goes as it starts', async () => {
  const { w, ids, links } = await three((_kept, w, links) => {
    // The core found it gone, and took it off its list; the next look here would have dropped its record.
    w.machines.links.delete(links[0]!)
    w.fake.boxes.delete([...w.fake.boxes.keys()][0]!)
  })
  await w.overview.until((o) => o.machines.length === 2, 'its record gone', 8_000)
  await goOn(w, ids, links)
}, 40_000)

for (const [what, edit, says] of [
  ['its threads can’t be watched', (_k, w, links) => { w.machines.state.broken = (asked, link) => asked === 'watch' && link === links[0] ? 'fails' : undefined }, /watch is broken/],
  ['its record has lost its parts', (kept) => { for (const key of ['steps', 'warnings', 'commands', 'lanes', 'cost', 'provider']) delete kept.machines[0][key] }, undefined],
  ['its record is of a provider there isn’t', (kept) => { kept.machines[0].provider = 'nowhere' }, /No provider nowhere/],
  ['it was being made, from a folder that’s gone', (kept) => { Object.assign(kept.machines[0], { phase: 'creating', step: 'checkout', link: undefined, given: undefined, project: { ...kept.machines[0].project, source: '/nowhere' } }) }, /\/nowhere|not a git|isn't a git|cannot change|no such/i],
  ['it was being deleted, and can’t be', (kept, w) => {
    const box = kept.machines[0].boxId
    Object.assign(kept.machines[0], { phase: 'deleting' })
    w.fake.state.broken = (method, path) => method === 'DELETE' && path.includes(box) ? 'fails' : undefined
  }, /Not deleted yet/],
  ['its setup was running, and its Box answers nothing', (kept, w) => {
    const box = kept.machines[0].boxId
    kept.machines[0].setup = { state: 'running', at: 1 }
    w.fake.state.broken = (_method, path) => path.includes(box) ? 'hangs' : undefined
  }, undefined],
  ['its deletion can’t be put off, nor its core asked', (kept, w, links) => {
    w.box(kept.machines[0].id).expiresAt = new Date(Date.now() + DAY).toISOString()
    w.box(kept.machines[0].id).state = 'paused'
    w.machines.state.broken = (asked, link) => link === links[0] && asked !== 'watch' ? 'hangs' : undefined
  }, undefined],
] as [string, Parameters<typeof three>[0], RegExp | undefined][]) {
  it(`the rest go on when ${what}`, async () => {
    const { w, ids, links } = await three(edit)
    await goOn(w, ids, links)
    if (says) await w.until(ids[0]!, (m) => says.test([m.error, ...m.warnings].join(' ')), 'said on its row', 8_000)
    // Listed, whatever's wrong with it.
    expect(w.machine(ids[0]!)).toBeTruthy()
  }, 60_000)
}

it('one from before that can’t be checked doesn’t keep the others from being taken over', async () => {
  const { w, ids, links } = await three((kept, w) => {
    for (const l of w.machines.links.values()) { delete l.owner; delete l.kind }
    delete w.machines.state.owner
    w.machines.claims.length = 0
    const box = kept.machines[0].boxId
    // Not listed any more, and asked for itself, it fails.
    w.box(kept.machines[0].id).labels = {}
    w.fake.state.broken = (_method, path) => path.includes(box) ? 'fails' : undefined
  })
  await w.daemon.until(() => Boolean(w.machines.state.owner), 'owned', 8_000)
  expect(w.machines.claims.map((c) => c.id)).toEqual(links.slice(1))
  await w.until(ids[0]!, (m) => m.warnings.join().includes("isn't taken over"), 'said on its row')
  await goOn(w, ids, links)
}, 60_000)

it('its state unread, nothing is taken for left behind: it’s read again, and goes on', async () => {
  const w = await world()
  const { id } = await w.create()
  await w.until(id, (m) => m.shown === 'awake', 'awake')
  let fails = 3
  w.handle.readFails = () => { if (fails-- > 0) throw new Error('EMFILE: too many open files') }
  await w.daemon.restart()
  await w.overview.until((o) => Boolean(o?.problem?.includes('EMFILE')), 'said', 8_000)
  expect([...w.fake.boxes.values()].map((b) => b.state)).toEqual(['running'])
  await w.until(id, (m) => m.shown === 'awake', 'back', 8_000)
  expect(w.overview.value.left).toBeUndefined()
  expect([...w.fake.boxes.values()].map((b) => b.state)).toEqual(['running'])
}, 40_000)

it('a machine the core has lost, its Box still there, is stopped and shown left behind', async () => {
  const { w, ids, links } = await three((_kept, w, links) => { w.machines.links.delete(links[0]!) })
  await w.overview.until((o) => o.left?.length === 1 && o.machines.length === 2, 'left behind', 10_000)
  await w.daemon.until(() => [...w.fake.boxes.values()][0]!.state === 'paused', 'stopped')
  await goOn(w, ids, links)
}, 40_000)
