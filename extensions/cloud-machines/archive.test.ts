// What a VM has, brought home before it goes: every kind of thing git keeps, and what isn't committed, against real
// repositories (the stand-in Box's checkout, and the one here). What's asked holds for the contents it was asked about;
// what changes meanwhile starts it over. (What can't be brought: archive-lost.test.ts.)
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { at, commit, fakeJob, git, has, vm } from './test-world.ts'

it('brings home every branch, tag, detached tip and stash, and what isn’t committed once the user says so; what’s there last is what was brought', async () => {
  const { machine, cwd, owner, archive, home, branch } = await vm('a1')
  const own = [await commit(cwd, 'one.txt'), await commit(cwd, 'two.txt')]
  // A stash; then a commit on main, one on no branch, a lane's worktree with work of its own, tags of both sorts.
  await writeFile(join(cwd, 'README.md'), 'stashed')
  await git(cwd, 'stash', 'push', '-qm', 'half an idea')
  const stash = await at(cwd, 'rev-parse', 'refs/stash')
  await git(cwd, 'worktree', 'add', '-q', '-b', 'superego/lane', '../lane', 'main')
  const lane = await commit(join(cwd, '..', 'lane'), 'lane.txt')
  await writeFile(join(cwd, '..', 'lane', 'more.txt'), 'the lane’s too')
  await git(cwd, 'worktree', 'add', '-q', '--detach', '../loose', 'main')
  const loose = await commit(join(cwd, '..', 'loose'), 'loose.txt')
  await git(cwd, 'worktree', 'add', '-q', '../on-main', 'main')
  const onMain = await commit(join(cwd, '..', 'on-main'), 'main.txt')
  await git(cwd, 'tag', 'light', own[0]!)
  await git(cwd, 'tag', '-am', 'said', 'heavy', own[1]!)
  // Not committed: changed, new (with a name that isn't plain), deleted, staged, staged as deleted; and ignored.
  await writeFile(join(cwd, 'one.txt'), 'changed')
  await writeFile(join(cwd, 'ny fil é.txt'), 'new')
  await rm(join(cwd, 'two.txt'))
  await writeFile(join(cwd, 'staged.txt'), 'staged')
  await git(cwd, 'add', 'staged.txt')
  await git(cwd, 'rm', '-q', '.agents/resume')
  await mkdir(join(cwd, 'config'), { recursive: true })
  await writeFile(join(cwd, 'config', 'master.key'), 'ignored')

  const job = fakeJob('job', { 'files:': 'commit', 'name:': 'other' })
  const brought = await archive({}, job)
  expect(job.said.asked.map((q) => q.id.split(':')[0])).toEqual(['files', 'name'])
  expect(job.said.asked[0]).toMatchObject({
    title: 'Commit 7 changes before archiving?', detail: 'Anything not committed is deleted with the VM.', dialog: true,
    items: ['acme-app/.agents/resume', 'acme-app/ny fil é.txt', 'acme-app/one.txt', 'acme-app/staged.txt', 'acme-app/two.txt', 'lane/more.txt', expect.stringMatching(/^Stash: On .*half an idea$/)],
  })
  const [{ checkout, commits }] = brought.checkouts as [typeof brought.checkouts[0]]
  expect(checkout).toBe(home)
  for (const sha of [...own, stash, lane, loose, onMain, ...commits]) expect(await has(home, sha), sha).not.toBe('')
  expect(commits).toEqual(expect.arrayContaining([stash, loose, onMain]))
  expect(await at(home, 'show', `${branch}:one.txt`)).toBe('changed')
  expect(await at(home, 'show', `${branch}:ny fil é.txt`)).toBe('new')
  expect(await at(home, 'show', `${branch}:staged.txt`)).toBe('staged')
  await expect(at(home, 'show', `${branch}:two.txt`)).rejects.toThrow()
  expect(await at(home, 'show', 'superego/lane:more.txt')).toBe('the lane’s too')
  expect(await at(home, 'log', '-2', '--format=%s', branch)).toBe('Work in progress: Fix the dates\nWork in progress, staged: Fix the dates')
  // This computer's own main is as it was: the VM's has another name here.
  expect(await at(home, 'rev-parse', 'main-2')).toBe(onMain)
  expect(await at(home, 'cat-file', '-t', 'heavy')).toBe('tag')
  expect(brought.ended).toMatchObject({ title: `${branch} is on this computer`, next: { cwd: home, options: { worktrees: { base: branch } } } })
  expect(brought.ended.detail).toContain('4 commits.')
  expect(await at(home, 'for-each-ref', 'refs/superego')).toBe('')
  // The last look: everything there stopped, and it's as it was brought.
  expect(await owner.print(machine, { last: true })).toBe(brought.print)
  await writeFile(join(cwd, 'config', 'master.key'), 'ignored, changed')
  expect(await owner.print(machine, { last: false })).toBe(brought.print)
  await writeFile(join(cwd, 'one.txt'), 'and changed again')
  expect(await owner.print(machine, { last: true })).not.toBe(brought.print)
}, 60_000)

it('leaves what isn’t committed to go with the VM when the user says so, stashes too, and brings the rest', async () => {
  const { w, machine, cwd, owner, archive, home, branch } = await vm('d1')
  const own = await commit(cwd, 'one.txt')
  await writeFile(join(cwd, 'README.md'), 'stashed')
  await git(cwd, 'stash', '-q')
  await writeFile(join(cwd, 'scratch.txt'), 'not wanted')
  const brought = await archive({ 'files:': 'delete' })
  expect(brought.checkouts[0]!.commits.sort()).toEqual([own, await at(cwd, 'rev-parse', 'main')].sort())
  expect(await at(home, 'rev-parse', branch)).toBe(own)
  expect(brought.ended.detail).toBe('1 commit.')
  // Nothing is deleted by it: it goes with the VM.
  expect(await readFile(join(cwd, 'scratch.txt'), 'utf8')).toBe('not wanted')
  expect(await owner.print(machine, { last: true })).toBe(brought.print)
  // Not so after all: a start brings back what the last look stopped.
  const box = join(cwd, '..', '..')
  expect(await readFile(join(box, 'stilled'), 'utf8')).toBe('yes')
  await owner.start(machine)
  await expect(readFile(join(box, 'stilled'))).rejects.toThrow()
  expect(w.rec(w.engine().kept().machines[0]!.id).stilled).toBeUndefined()
}, 40_000)

it('asks for another name where one is taken here by other commits, and keeps to it when it’s run again', async () => {
  const { cwd, archive, home, branch } = await vm('n1')
  const own = await commit(cwd, 'one.txt')
  await git(home, 'branch', branch)
  await git(home, 'checkout', '-q', branch)
  const theirs = await commit(home, 'mine.txt')
  await git(home, 'checkout', '-q', 'main')
  // Main there has a commit main here hasn't.
  await git(cwd, 'checkout', '-q', 'main')
  const onMain = await commit(cwd, 'main.txt')
  await git(cwd, 'checkout', '-q', branch)
  const job = fakeJob('job', { 'name:': 'other' })
  const brought = await archive({}, job)
  expect(job.said.asked.map((q) => [q.title, q.failed, q.choices.map((c) => c.label)])).toEqual([
    [`Not archived: ${branch} is already a branch here, with other commits`, true, [`Bring it as ${branch}-2`, 'Keep working']],
    ['Not archived: main is already a branch here, with other commits', true, ['Bring it as main-2', 'Keep working']],
  ])
  expect(await at(home, 'rev-parse', branch, `${branch}-2`, 'main-2')).toBe(`${theirs}\n${own}\n${onMain}`)
  expect(brought.ended).toMatchObject({ title: `${branch}-2 is on this computer`, detail: '1 commit. Here too: main-2.' })
  // Again, after more was done there: the branches it brought move on, and nothing is asked.
  const more = await commit(cwd, 'more.txt')
  const again = fakeJob('job')
  await archive({}, again)
  expect(again.said.asked).toEqual([])
  expect(await at(home, 'rev-parse', `${branch}-2`)).toBe(more)
}, 40_000)

it('asks again when a file changes while the user is asked, and starts over when something is committed as it’s brought', async () => {
  const { w, machine, cwd, owner, archive, home, branch } = await vm('c1')
  await writeFile(join(cwd, 'draft.txt'), 'first')
  let asked = 0
  const job = fakeJob('job', {
    'files:': async () => {
      // Another file appears, and the one asked about is something else, before the answer: both are asked about again.
      if (asked++ === 0) { await writeFile(join(cwd, '.env'), 'SECRET=1'); await writeFile(join(cwd, 'draft.txt'), 'second') }
      return 'commit'
    },
  })
  const brought = await archive({}, job)
  expect(job.said.asked.map((q) => q.items)).toEqual([['draft.txt'], ['.env', 'draft.txt']])
  expect(new Set(job.said.asked.map((q) => q.id)).size).toBe(2)
  expect(await at(home, 'show', `${branch}:draft.txt`)).toBe('second')
  expect(await owner.print(machine, { last: false })).toBe(brought.print)

  // A commit made there after its branches were fetched, before the second look.
  let once = false
  let late = ''
  const second = fakeJob('job')
  second.job.step = ((step) => (text: string) => {
    step(text)
    if (text.startsWith('Bringing') && !once) { once = true; void commit(cwd, 'late.txt').then((sha) => { late = sha }) }
  })(second.job.step)
  const after = await archive({}, second)
  await w.daemon.until(() => Boolean(late), 'the late commit')
  // Whenever it landed, what's answered has it or its print doesn't match: never one without the other.
  if (after.checkouts[0]!.commits.includes(late)) expect(await has(home, late)).not.toBe('')
  else expect(await owner.print(machine, { last: true })).not.toBe(after.print)
}, 40_000)


it('fails the last look with why, when what runs there can’t all be stopped', async () => {
  const { machine, owner, archive } = await vm('q1', { scripts: { 'quiet.sh': async (_box, _args, say) => { say('Warning: something\nstill running: redis\n'); return 1 } } })
  await archive()
  await expect(owner.print(machine, { last: true })).rejects.toThrow('what runs there couldn’t be stopped: still running: redis'.replace('’', "'"))
}, 40_000)
