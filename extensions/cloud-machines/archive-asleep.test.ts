// A VM packed as it goes to sleep, and put away by that while it sleeps: every branch, tag and commit on neither is here already, in
// refs no branch list shows; what's asked and brought is as if it were awake; nothing done there at any moment around the
// packing and the pause is lost; and wherever it isn't certain it's as it went to sleep, there's no sign that it is, so
// the core wakes it. Against real repositories and the stand-in for Cubicle (the look itself: scripts.test.ts).
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { Json, MachineArchive } from 'superego'
import { at, commit, fakeJob, git, has, idle, vm } from './test-world.ts'

type Vm = Awaited<ReturnType<typeof vm>>
const call = () => ({ signal: AbortSignal.timeout(60_000) })
const refs = (dir: string) => at(dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/superego')
const boxOf = (v: Vm) => [...v.w.fake.boxes.values()][0]!
const whose = (v: Vm, kept = false): MachineArchive => ({ machine: v.machine, ...(kept ? {} : { thread: idle('12') }), threads: [idle('12')] })
/** Put to sleep as the core does: packed, then stopped with that. */
async function sleep(v: Vm, between: () => unknown = () => {}) {
  const pack = await v.owner.pack(whose(v), call())
  await between()
  const stopped = await v.owner.stop(v.machine, call(), pack)
  return { pack, sleep: stopped?.sleep }
}
const asleep = (v: Vm, pack: Json | undefined, job = fakeJob('job'), kept = false) => v.owner.archive({ ...whose(v, kept), pack: pack! }, job.job)
/** What was run on its Box, by script. */
const ran = (v: Vm) => v.w.fake.commandsOf(boxOf(v).id).map((c) => c.argv[3] ?? (c.argv[2]!.includes('hand-over.json') ? 'hand-over' : 'inventory'))
/** How many times git reached for it from here. */
const mine = (v: Vm) => v.w.fake.seen.length

it('is put away by what it was packed with, never reached for: every branch, tag, and detached tip, a name taken here asked about', async () => {
  const v = await vm('p1')
  const { cwd, home, branch } = v
  const own = await commit(cwd, 'one.txt')
  await writeFile(join(cwd, 'README.md'), 'changed')
  await git(cwd, 'worktree', 'add', '-q', '--detach', '../loose', 'main')
  const loose = await commit(join(cwd, '..', 'loose'), 'loose.txt')
  await git(cwd, 'worktree', 'add', '-q', '../on-main', 'main')
  const onMain = await commit(join(cwd, '..', 'on-main'), 'main.txt')
  await git(cwd, 'tag', '-am', 'said', 'heavy', own)
  await git(cwd, 'update-ref', 'refs/notes/mine', own)
  const tip = await commit(cwd, 'two.txt')
  const branches = await at(home, 'for-each-ref', 'refs/heads', 'refs/tags', 'refs/remotes')
  const { pack, sleep: sign } = await sleep(v)
  expect(sign).toBe(String(Date.parse(boxOf(v).expiresAt!)))
  // Here, and nothing of it the user's to see: no branch, no tag, no FETCH_HEAD.
  expect(await at(home, 'for-each-ref', 'refs/heads', 'refs/tags', 'refs/remotes')).toBe(branches)
  expect(await at(home, 'branch', '--all')).toBe('* main')
  expect(await refs(home)).toContain(loose)
  await expect(at(home, 'rev-parse', '--verify', '--quiet', 'FETCH_HEAD')).rejects.toThrow()

  const before = mine(v)
  const job = fakeJob('job', { 'files:': 'delete', 'name:': 'other' })
  const brought = await asleep(v, pack, job)
  if (brought === 'start') throw new Error('it asked to be started')
  expect(v.w.fake.seen.slice(before).filter((r) => r.method !== 'GET')).toEqual([])
  expect(boxOf(v).state).toBe('paused')
  expect(job.said.asked.map((q) => [q.id.split(':')[0], q.title])).toEqual([['files', 'Commit 1 file before archiving?'], ['name', 'Not archived: main is already a branch here, with other commits']])
  for (const sha of [own, loose, onMain, ...brought.checkouts[0]!.commits]) expect(await has(home, sha), sha).not.toBe('')
  expect(await at(home, 'rev-parse', branch, 'main-2')).toBe(`${tip}\n${onMain}`)
  expect(brought.ended.title).toBe(`${branch} is on this computer`)
  expect(job.said.steps.join()).not.toMatch(/Wak/)
  // The same sleep, still.
  expect(await v.owner.slept(v.machine)).toBe(sign)
  await v.owner.delete(v.machine)
  // What was held here went with it.
  expect(await refs(home)).toBe('')
}, 60_000)

it('asks for the VM to commit something there, and once it’s up the answer stands', async () => {
  const v = await vm('p2')
  await writeFile(join(v.cwd, 'loose.txt'), 'x')
  const { pack } = await sleep(v)
  const job = fakeJob('job', { 'files:': 'commit' })
  expect(await asleep(v, pack, job)).toBe('start')
  await v.owner.start(v.machine)
  await v.archive({}, job)
  // The same question by the same id: the core answers it as it was.
  expect(new Set(job.said.asked.map((q) => q.id)).size).toBe(1)
  expect(await at(v.home, 'show', `${v.branch}:loose.txt`)).toBe('x')
}, 40_000)

const WORK: Record<string, (cwd: string) => Promise<unknown>> = {
  file: (cwd) => writeFile(join(cwd, 'late.txt'), 'late'),
  commit: (cwd) => commit(cwd, 'late.txt'),
  detached: async (cwd) => { await git(cwd, 'checkout', '-q', '--detach'); await commit(cwd, 'late.txt') },
}
it('has no sign of a sleep something was done before that isn’t in its pack, whatever it was and whenever', async () => {
  for (const [what, work] of Object.entries(WORK)) {
    const v = await vm(`w-${what}`)
    // While its commits are fetched here: in the pack, or there's none.
    const { run } = v.w.handle.git
    let once = false
    v.w.handle.git.run = async (dir, args, options) => {
      if (args.includes('fetch') && !once) { once = true; await work(v.cwd) }
      return run(dir, args, options)
    }
    const during = await sleep(v).catch((error: Error) => error)
    if (!(during instanceof Error)) expect(during.sleep, `${what}, as it’s fetched`).toBeUndefined()
    v.w.handle.git.run = run
    await v.owner.stop(v.machine, call())
    await v.owner.start(v.machine)
    // Before it's packed: it's in it.
    const before = await sleep(v)
    expect(before.sleep, `${what}, before`).toBeTruthy()
    const now = await at(v.cwd, 'rev-parse', 'HEAD')
    expect(what === 'file' ? JSON.stringify(before.pack) : await refs(v.home), what).toContain(what === 'file' ? 'late.txt' : now)
    // Between the pack and the last look.
    await v.owner.start(v.machine)
    const after = await sleep(v, async () => { await writeFile(join(v.cwd, 'README.md'), `later ${what}`); if (what !== 'file') await git(v.cwd, 'commit', '-qam', 'later') })
    expect(after.sleep, `${what}, after`).toBeUndefined()
    expect(boxOf(v).state).toBe('paused')
  }
}, 120_000)

it('keeps no stash here: with one there, whenever it was made, there’s no pack or no sign, and it’s asked about once it’s up', async () => {
  const v = await vm('s1')
  const between = async () => { await writeFile(join(v.cwd, 'README.md'), 'stashed'); await writeFile(join(v.cwd, 'secret.txt'), 'x'); await git(v.cwd, 'stash', 'push', '-q', '--include-untracked') }
  expect((await sleep(v, between)).sleep).toBeUndefined()
  await v.owner.start(v.machine)
  const again = await sleep(v)
  expect(again).toEqual({ pack: undefined, sleep: undefined })
  await expect(at(v.home, 'cat-file', '-t', await at(v.cwd, 'rev-parse', 'refs/stash'))).rejects.toThrow()
  await v.owner.start(v.machine)
  const job = fakeJob('job', { 'files:': 'delete' })
  await v.archive({}, job)
  expect(job.said.asked[0]!.items).toEqual([expect.stringMatching(/^Stash: /)])
}, 40_000)

it('has no sign while something of the user’s runs there, a file can’t be read, or Cubicle says nothing of when it’d be deleted; it sleeps all the same', async () => {
  const v = await vm('p3')
  const home = join(v.cwd, '..', '..')
  await writeFile(join(home, 'busy'), 'node')
  expect((await sleep(v)).sleep).toBeUndefined()
  expect(boxOf(v).state).toBe('paused')
  await rm(join(home, 'busy'))
  await v.owner.start(v.machine)

  // Not a worktree any more: its inventory is a failure, so there's no pack.
  await git(v.cwd, 'worktree', 'add', '-q', '-b', 'lane', '../lane')
  await rm(join(v.cwd, '..', 'lane', '.git'))
  await expect(v.owner.pack(whose(v), call())).rejects.toThrow(/couldn't read/)
  expect(await v.owner.stop(v.machine, call())).toBeUndefined()
  await v.owner.start(v.machine)
  await rm(join(v.cwd, '..', 'lane'), { recursive: true })

  // An account whose Boxes aren't deleted for being idle: a start and a pause leave no trace there.
  v.w.fake.state.noExpiry = true
  expect((await sleep(v)).sleep).toBeUndefined()
  await v.owner.start(v.machine)
  // So it isn't got ready for nothing the next time.
  const count = ran(v).length
  expect(await v.owner.pack(whose(v), call())).toBeUndefined()
  expect(ran(v)).toHaveLength(count)
}, 60_000)

it('knows another sleep from its own: started behind this computer’s back and paused again, running, failed', async () => {
  const v = await vm('p4')
  const { sleep: sign } = await sleep(v)
  expect(await v.owner.slept(v.machine)).toBe(sign)
  // Paused again while it's paused, it's the same one.
  await v.w.engine().owner.stop(v.machine, call())
  expect(await v.owner.slept(v.machine)).toBe(sign)
  const box = boxOf(v)
  box.failure = 'The Box’s host restarted. Waiting for recovery.'
  expect(await v.owner.slept(v.machine)).toBeUndefined()
  box.failure = null
  // Its disk put back from a snapshot while it's paused: when it'd be deleted stays as it was, its memory doesn't.
  box.forgot = true
  expect(await v.owner.slept(v.machine)).toBeUndefined()
  box.forgot = false
  box.state = 'running'
  box.expiresAt = null
  expect(await v.owner.slept(v.machine)).toBeUndefined()
  await new Promise((r) => setTimeout(r, 5))
  box.state = 'paused'
  box.expiresAt = new Date(Date.now() + 14 * 24 * 3600_000).toISOString()
  expect(await v.owner.slept(v.machine)).not.toBe(sign)
}, 40_000)

it('fetches nothing twice for a VM that sleeps and wakes, only what’s new, and lets go of what’s gone there', async () => {
  const v = await vm('p5')
  let fetches = 0
  const { run } = v.w.handle.git
  v.w.handle.git.run = (dir, args, options) => { if (args.includes('fetch')) fetches++; return run(dir, args, options) }
  await commit(v.cwd, 'one.txt')
  await git(v.cwd, 'branch', 'lane')
  for (let n = 0; n < 3; n++) { expect((await sleep(v)).sleep).toBeTruthy(); await v.owner.start(v.machine) }
  expect(fetches).toBe(1)
  const two = await commit(v.cwd, 'two.txt')
  // A branch where a folder of branches is now; and a ref of another sort, there at one sleep and gone by the next.
  await git(v.cwd, 'update-ref', 'refs/notes/mine', 'HEAD~1')
  expect((await sleep(v)).sleep).toBeTruthy()
  expect(await refs(v.home)).toContain('/other/notes/mine ')
  await v.owner.start(v.machine)
  await git(v.cwd, 'update-ref', '-d', 'refs/notes/mine')
  await git(v.cwd, 'branch', '-D', 'lane')
  await git(v.cwd, 'branch', 'lane/a')
  expect((await sleep(v)).sleep).toBeTruthy()
  expect(fetches).toBe(3)
  const held = await refs(v.home)
  expect(held).toContain(two)
  expect(held).toContain('/heads/lane/a ')
  expect(held.split('\n')).toHaveLength(3)
}, 60_000)

it('given up as the user writes to it, nothing of it goes on; what takes too long isn’t tried again as it is', async () => {
  const v = await vm('p6')
  await commit(v.cwd, 'one.txt')
  const { run } = v.w.handle.git
  let begun = 0
  v.w.handle.git.run = (dir, args, options) => {
    if (!args.includes('fetch')) return run(dir, args, options)
    begun++
    return new Promise((_, reject) => options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason), { once: true }))
  }
  const give = async (kind: string) => {
    const wanted = new AbortController()
    const packing = v.owner.pack(whose(v), { signal: wanted.signal }).catch((error: { kind: string }) => error.kind)
    await v.w.daemon.until(() => begun > 0, 'fetching')
    begun = 0
    wanted.abort(Object.assign(new Error('no'), { kind }))
    expect(await packing).toBe(kind)
  }
  await give('busy')
  await give('owner')
  expect(await v.owner.pack(whose(v), call())).toBeUndefined()
  v.w.handle.git.run = run
  await commit(v.cwd, 'two.txt')
  expect(await v.owner.pack(whose(v), call())).toBeTruthy()
}, 40_000)

it('is woken when what it was packed with isn’t all here any more, its checkout moved, or it was packed as its thread’s and is kept now', async () => {
  const v = await vm('p7')
  await commit(v.cwd, 'one.txt')
  const { pack } = await sleep(v)
  expect(await asleep(v, pack, fakeJob('job'), true)).toBe('start')
  const [held] = (await refs(v.home)).split('\n')
  await git(v.home, 'update-ref', '-d', held!.split(' ')[0]!)
  expect(await asleep(v, pack)).toBe('start')
  await v.owner.start(v.machine)
  const again = await sleep(v)
  await mkdir(join(v.home, '..', 'elsewhere'), { recursive: true })
  await rm(join(v.home, '.git'), { recursive: true })
  expect(await asleep(v, again.pack)).toBe('start')
}, 40_000)

it('Superego there is let go again when it isn’t paused after all', async () => {
  const v = await vm('p8')
  const pack = await v.owner.pack(whose(v), call())
  v.w.fake.fault({ route: 'pause', status: 500, code: 'internal' })
  await expect(v.owner.stop(v.machine, call(), pack)).rejects.toThrow(/500/)
  const rec = () => v.w.engine().kept().machines[0]!
  await v.w.daemon.until(() => ran(v).length > 0 && rec().held === undefined, 'let go')
  await v.owner.stop(v.machine, call())
  await v.owner.start(v.machine)
  expect(rec().held).toBeUndefined()
}, 40_000)
