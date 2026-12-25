// What a review of the archive found, each a way to lose work without a word, shown failing before its fix: a checkout
// gone from here, a staged version, contents changed under an answer, work inside a clean submodule, a project added
// late, and a name agreed to that isn't the one used. The rule: what isn't certainly kept is asked about, and whatever
// isn't as it was agreed to starts over.
import { writeFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { at, awake, commit, fakeJob, git, has, repo, vm, world } from './test-world.ts'

it('1: with no checkout here any more, the commit it started from is asked about too, and what its remote had', async () => {
  const { cwd, archive, home, branch } = await vm('v1')
  await git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  await rename(home, `${home}-moved`)
  const job = fakeJob('job', { 'nowhere:': 'delete' })
  const brought = await archive({}, job)
  expect(job.said.asked).toMatchObject([{ title: 'These branches have nowhere to go here', items: ['main', branch] }])
  expect(brought.checkouts).toEqual([])
  await rename(`${home}-moved`, home)
}, 40_000)

it('2: a staged version is kept as a commit of its own, under the one of what’s in the folder; one staged and then undone too', async () => {
  const { cwd, archive, home, branch } = await vm('v2')
  await writeFile(join(cwd, 'README.md'), 'staged')
  await git(cwd, 'add', 'README.md')
  await writeFile(join(cwd, 'README.md'), 'and changed since')
  await writeFile(join(cwd, '.gitignore'), 'staged, then undone')
  await git(cwd, 'add', '.gitignore')
  await writeFile(join(cwd, '.gitignore'), 'config/master.key\n')
  await archive({ 'files:': 'commit' })
  expect(await at(home, 'log', '--format=%s', '-2', branch)).toBe('Work in progress: Fix the dates\nWork in progress, staged: Fix the dates')
  expect(await at(home, 'show', `${branch}~1:README.md`)).toBe('staged')
  expect(await at(home, 'show', `${branch}~1:.gitignore`)).toBe('staged, then undone')
  expect(await at(home, 'show', `${branch}:README.md`)).toBe('and changed since')
  expect(await at(home, 'show', `${branch}:.gitignore`)).toBe('config/master.key')
}, 40_000)

it('2: a merge with conflicts can’t be committed from here, and says so; what was being merged comes all the same', async () => {
  const { cwd, archive, home, branch } = await vm('v2b')
  await git(cwd, 'checkout', '-q', '--detach')
  const theirs = await commit(cwd, 'README.md', 'theirs')
  await git(cwd, 'checkout', '-q', branch)
  await commit(cwd, 'README.md', 'ours')
  await git(cwd, 'merge', theirs).catch(() => {})
  await writeFile(join(cwd, 'also.txt'), 'x')
  const job = fakeJob('job', { 'files:': 'delete' })
  await archive({}, job)
  expect(job.said.asked[0]).toMatchObject({ title: '2 things here can’t be committed', items: ['README.md', 'also.txt'], choices: [{ id: 'cancel' }, { id: 'delete' }] })
  expect(job.said.asked[0]!.detail).toContain('README.md (in a merge with conflicts)')
  expect(await has(home, theirs)).not.toBe('')
}, 40_000)

it('3: a file that’s something else by the time it’s committed is asked about again, not committed as what was agreed to', async () => {
  const { cwd, archive, home, branch } = await vm('v3')
  await writeFile(join(cwd, 'draft.txt'), 'agreed to')
  const job = fakeJob('job', { 'files:': 'commit' })
  let once = false
  const { step } = job.job
  job.job.step = (text) => { step(text); if (text.startsWith('Committing') && !once) { once = true; writeFileSync(join(cwd, 'draft.txt'), 'a secret since') } }
  await archive({}, job)
  expect(job.said.asked.map((q) => q.items)).toEqual([['draft.txt'], ['draft.txt']])
  expect(new Set(job.said.asked.map((q) => q.id)).size).toBe(2)
  expect(await at(home, 'log', '--format=%s', 'main..' + branch)).toBe('Work in progress: Fix the dates')
}, 40_000)

it('4: work of a submodule’s own, on another branch or in a stash, is asked about though its parent is clean', async () => {
  const { cwd, machine, owner, archive } = await vm('v4')
  const lib = await repo({ 'lib.txt': 'lib' })
  await git(cwd, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, 'lib')
  await git(cwd, 'commit', '-qm', 'with a lib')
  const sub = join(cwd, 'lib')
  const clean = fakeJob('job')
  await archive({}, clean)
  expect(clean.said.asked).toEqual([])
  const was = await at(sub, 'rev-parse', 'HEAD')
  await git(sub, 'checkout', '-q', '-b', 'mine')
  await commit(sub, 'mine.txt')
  await git(sub, 'checkout', '-q', was)
  expect(await at(cwd, 'status', '--porcelain')).toBe('')
  const job = fakeJob('job', { 'files:': 'delete' })
  const brought = await archive({}, job)
  expect(job.said.asked[0]).toMatchObject({ title: '1 thing here can’t be committed', items: ['lib'] })
  await git(sub, 'branch', '-qD', 'mine')
  await writeFile(join(sub, 'lib.txt'), 'stashed')
  await git(sub, 'stash', '-q')
  expect(await owner.print(machine, { last: false })).not.toBe(brought.print)
  const stashed = fakeJob('job', { 'files:': 'delete' })
  await archive({}, stashed)
  expect(stashed.said.asked[0]!.items).toEqual(['lib'])
  // Not checked out any more, its repository is there all the same.
  await git(cwd, 'rm', '-q', 'lib')
  await git(cwd, 'commit', '-qm', 'without it')
  const gone = fakeJob('job', { 'files:': 'delete' })
  await archive({}, gone)
  expect(gone.said.asked[0]!.items).toEqual(['.git/modules/lib'])
}, 60_000)

it('5: a project added on a kept machine after the first look changes what the last one prints', async () => {
  const w = await world()
  await w.daemon.until(() => Boolean(w.machines.state.owner), 'owned')
  const { id } = await w.create({ project: undefined, environment: undefined })
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  const { owner } = w.engine()
  const home = w.box(id).home
  const brought = awake(await owner.archive({ machine: m.link!, threads: [] }, fakeJob('job').job))
  expect(await owner.print(m.link!, { last: false })).toBe(brought.print)
  await mkdir(join(home, '.superego'), { recursive: true })
  await git(home, 'clone', '-q', await repo({ 'a.txt': 'a' }), 'late')
  await writeFile(join(home, '.superego', 'projects.json'), JSON.stringify({ projects: [{ id: 'p-late', name: 'Late', paths: [join(home, 'late')] }], declined: [] }))
  expect(await owner.print(m.link!, { last: true })).not.toBe(brought.print)
  const again = fakeJob('job', { 'nowhere:': 'delete' })
  await owner.archive({ machine: m.link!, threads: [] }, again.job)
  expect(again.said.asked[0]).toMatchObject({ items: ['main'], detail: 'Late has no checkout on this computer. It’s deleted with the VM.' })
  await writeFile(join(home, '.superego', 'projects.json'), '{ not json')
  await expect(owner.print(m.link!, { last: true })).rejects.toThrow(/couldn't read .*projects\.json/)
}, 40_000)

it('19: another name than the one agreed to is asked about', async () => {
  const { cwd, archive, home, branch } = await vm('v19')
  await commit(cwd, 'one.txt')
  await git(home, 'branch', branch)
  await git(home, 'checkout', '-q', branch)
  await commit(home, 'mine.txt')
  await git(home, 'checkout', '-q', 'main')
  const suspend = () => { throw new Error('suspended') }
  const first = fakeJob('job', { 'name:': suspend })
  await expect(archive({}, first)).rejects.toThrow('suspended')
  await git(home, 'branch', `${branch}-2`)
  const second = fakeJob('job', { 'name:': suspend })
  await expect(archive({}, second)).rejects.toThrow('suspended')
  expect(second.said.asked[0]!.choices[0]!.label).toBe(`Bring it as ${branch}-3`)
  expect(second.said.asked[0]!.id).not.toBe(first.said.asked[0]!.id)
}, 40_000)

it('large files git LFS keeps beside git don’t come with a branch, so they’re asked about, unless they’re here', async () => {
  const { cwd, archive, home } = await vm('lfs')
  const name = 'ab12'.padEnd(64, '0')
  const put = async (dir: string) => { await mkdir(join(dir, '.git', 'lfs', 'objects', 'ab', '12'), { recursive: true }); await writeFile(join(dir, '.git', 'lfs', 'objects', 'ab', '12', name), 'big') }
  await put(cwd)
  const job = fakeJob('job', { 'large:': 'delete' })
  await archive({}, job)
  expect(job.said.asked[0]).toMatchObject({ title: '1 large file (git LFS) can’t be brought to this computer' })
  await put(home)
  const quiet = fakeJob('job')
  await archive({}, quiet)
  expect(quiet.said.asked).toEqual([])
}, 40_000)

it('Opus 2: projects that aren’t in git are asked about in one question, and the rest comes home', async () => {
  const w = await world()
  await w.daemon.until(() => Boolean(w.machines.state.owner), 'owned')
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  const home = w.box(id).home
  await mkdir(join(home, 'notes'), { recursive: true })
  await writeFile(join(home, 'notes', 'idea.txt'), 'x')
  await mkdir(join(home, '.superego'), { recursive: true })
  await writeFile(join(home, '.superego', 'projects.json'), JSON.stringify({ projects: [{ id: 'p-notes', name: 'Notes', paths: [join(home, 'notes')] }, { id: 'p-home', name: 'Home', paths: [home] }], declined: [] }))
  const own = await commit(join(home, 'dev', 'acme-app'), 'kept.txt')
  const { owner } = w.engine()
  const job = fakeJob('job', { 'plain:': 'delete', 'name:': 'other' })
  const brought = awake(await owner.archive({ machine: m.link!, threads: [] }, job.job))
  expect(job.said.asked[0]).toMatchObject({ title: '2 projects aren’t in git', detail: 'What’s in them is deleted with the VM.', items: ['~/notes', '~'], choices: [{ id: 'cancel' }, { id: 'delete', label: 'Delete them' }] })
  expect(await has(w.app, own)).not.toBe('')
  expect(await owner.print(m.link!, { last: true })).toBe(brought.print)
}, 40_000)
