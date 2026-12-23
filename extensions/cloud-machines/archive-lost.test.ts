// A VM's archive where something can't come home (archive.test.ts has what can): what can't be read or committed, what has
// no checkout here to go to, and a machine with nothing to bring. Each is said and asked about, never skipped.
import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { commit, fakeJob, git, repo, vm, world, type World } from './test-world.ts'

it('says what can’t be read, and what can’t be committed; never as if there were nothing', async () => {
  const { machine, cwd, owner, archive } = await vm('u1')
  await git(cwd, 'worktree', 'add', '-q', '-b', 'superego/lane', '../lane', 'main')
  const lane = join(cwd, '..', 'lane')
  await chmod(lane, 0o000)
  try {
    if (process.getuid?.() !== 0) {
      await expect(archive()).rejects.toThrow(/couldn't read .*lane/)
      await expect(owner.print(machine, { last: false })).rejects.toThrow(/couldn't read .*lane/)
    }
  } finally { await chmod(lane, 0o755) }
  // A repository inside the checkout, with work of its own.
  const inner = await repo({ 'inner.txt': 'x' })
  await git(cwd, 'clone', '-q', inner, 'vendor/inner')
  await commit(join(cwd, 'vendor', 'inner'), 'own.txt')
  const only = fakeJob('job', { 'files:': 'delete' })
  await archive({}, only)
  expect(only.said.asked[0]).toMatchObject({ title: '1 thing here can’t be committed', items: ['vendor/inner/'], choices: [{ id: 'cancel' }, { id: 'delete' }] })
  const print = await owner.print(machine, { last: false })
  await commit(join(cwd, 'vendor', 'inner'), 'more.txt')
  expect(await owner.print(machine, { last: false })).not.toBe(print)
  await writeFile(join(cwd, 'also.txt'), 'x')
  const both = fakeJob('job', { 'files:': 'commit' })
  await archive({}, both)
  expect(both.said.asked[0]).toMatchObject({ title: 'Commit 1 file before archiving?', detail: 'Anything not committed is deleted with the VM. That goes for vendor/inner/ whichever you pick: it’s a repository of its own.' })
}, 40_000)

it('brings nothing where there’s nothing, saying so; and waits on the user’s answer, given up with it', async () => {
  const { cwd, archive, home } = await vm('e1')
  const brought = await archive()
  expect(brought.ended).toEqual({ title: 'No commits to bring to this computer', next: { cwd: home } })
  await writeFile(join(cwd, 'x.txt'), 'x')
  // The core ends the run at a question (it asks in its own time, and runs it again): what it throws goes through.
  const suspended = new Error('suspended')
  await expect(archive({ 'files:': () => { throw suspended } })).rejects.toBe(suspended)
}, 40_000)

it('a kept machine: every project’s branches there, each to its checkout here; one with none here is asked about', async () => {
  const w: World = await world()
  await w.daemon.until(() => Boolean(w.machines.state.owner), 'owned')
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  const there = join(w.box(id).home, 'dev', 'acme-app')
  await git(w.box(id).home, 'clone', '-q', await repo({ 'a.txt': 'a' }), 'elsewhere')
  const elsewhere = join(w.box(id).home, 'elsewhere')
  await commit(there, 'kept.txt')
  w.fake.scripts['projects.sh'] = (_box, _args, say) => { say(JSON.stringify([{ id: w.project.id, name: 'Acme App', paths: [there] }, { id: 'p-other', name: 'Other', paths: [elsewhere] }])); return 0 }
  const { owner } = w.engine()
  const run = (job: ReturnType<typeof fakeJob>) => owner.archive({ machine: m.link!, threads: [] }, job.job)
  // Only what its remote has: nothing would be lost.
  const quiet = fakeJob('job', { 'name:': 'other' })
  const first = await run(quiet)
  expect(quiet.said.asked.map((q) => q.title)).toEqual(['Not deleted: main is already a branch here, with other commits'])
  expect(first).toMatchObject({ checkouts: [{ checkout: w.app }], ended: { title: 'main-2 is on this computer' } })
  await git(elsewhere, 'checkout', '-q', '-b', 'only-there')
  await commit(elsewhere, 'b.txt')
  const asked = fakeJob('job', { 'nowhere:': 'delete' })
  const brought = await run(asked)
  expect(asked.said.asked).toMatchObject([{ title: 'This branch has nowhere to go here', detail: 'Other has no checkout on this computer. It’s deleted with the VM.', items: ['only-there'], choices: [{ id: 'cancel' }, { id: 'delete', style: 'danger' }] }])
  expect(await owner.print(m.link!, { last: true })).toBe(brought.print)
}, 40_000)
