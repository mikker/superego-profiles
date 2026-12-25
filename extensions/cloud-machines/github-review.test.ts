// What two reviews of GitHub access found, each as it went wrong: Astra's (A, how it works with GitHub) and Opus's (O,
// what a repository, a VM or an agent could make of it). What's on a VM: github-scripts.test.ts and github-vm.test.ts; in
// the window: ui.test.tsx.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { start } from './github-world.ts'
import { ACTIONS, METHODS } from './shared.ts'
import { fakeJob, git, repo } from './test-world.ts'

it('O1: a checkout that joins a project by its own project file gets nothing by that project’s switch; nor one whose origin moves', async () => {
  const s = await start()
  await s.ready(['acme/app', 'acme/secret'])
  // Another repository, which says it's this project.
  const joins = await repo({ 'README.md': '# joins', '.superego/project.json': JSON.stringify({ id: s.project.id }) })
  await git(joins, 'remote', 'add', 'origin', 'https://github.com/acme/secret.git')
  await s.daemon.dispatch('project.create', { path: joins })
  const commit = (await git(joins, 'rev-parse', 'HEAD')).stdout.trim()
  const begin = await s.start('j1', 'Fix the dates', { cwd: joins, from: { commit, branch: 'main' } })
  const { machine } = await s.engine().prepare('cubicle', begin, { size: 'small' }, fakeJob(begin.id).job)
  expect(s.engine().kept().machines[0]!.project).toMatchObject({ id: s.project.id, source: joins })
  const ask = (repository?: string) => s.engine().owner.asked(machine, { name: 'cloud-machines.github', ...(repository ? { params: { repository } } : {}) }, { signal: AbortSignal.timeout(5_000) })
  await expect(ask()).rejects.toMatchObject({ kind: 'off', message: 'GitHub access for Acme App is on for acme/app, not acme/secret, which its checkout here is of: turn that on too in its project settings, on your computer.' })
  await expect(ask('acme/secret')).rejects.toMatchObject({ kind: 'off' })
  await expect(ask('acme/app')).rejects.toBeDefined()
  expect(s.hub.given()).toEqual([])
  // The project's own, moved to another repository since it was turned on.
  const vm = await s.vm('j2')
  expect((await vm.ask()).repository).toBe('acme/app')
  await git(s.app, 'remote', 'set-url', 'origin', 'https://github.com/acme/secret.git')
  await expect(vm.ask()).rejects.toMatchObject({ kind: 'off', message: expect.stringContaining('is on for acme/app, not acme/secret') })
  await rm(joins, { recursive: true, force: true })
}, 60_000)

it('A2, O7: a new VM’s first .agents/resume runs once it’s linked and home answers it; as a wake’s does', async () => {
  const s = await start()
  await s.ready()
  await mkdir(join(s.app, '.agents'), { recursive: true })
  await writeFile(join(s.app, '.agents', 'setup'), '#!/usr/bin/env bash\ntrue\n', { mode: 0o755 })
  await git(s.app, 'commit', '-qam', 'quiet')
  const answered: string[] = []
  const real = s.fake.scripts['resume.sh']
  s.fake.scripts['resume.sh'] = async (box, _args, say) => {
    const rec = s.engine().kept().machines.find((m) => m.boxId === box.id)!
    const state = rec.link ? s.machines.links.get(rec.link)?.state : 'none'
    const got = rec.link ? await s.engine().owner.asked(rec.link, { name: 'cloud-machines.github' }, { signal: AbortSignal.timeout(5_000) }).then((a) => (a as { repository: string }).repository, (e: Error) => e.message) : 'no link'
    answered.push(`${state}: ${got}`)
    say('exit 0\n')
    return 0
  }
  const vm = await s.vm('w1')
  expect(answered).toEqual(['connected: acme/app'])
  await s.engine().owner.stop(vm.machine)
  await s.machines.core.wake(vm.machine)
  expect(answered[1]).toMatch(/: acme\/app$/)
  s.fake.scripts['resume.sh'] = real!
}, 60_000)

it('A5: says an App is gone only when GitHub does; what else went wrong is said as it is, and what was known stays', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = await start()
  await s.ready()
  const check = async () => { await s.daemon.call(METHODS.github); return s.appOf()! }
  s.hub.state.listing = 404
  expect((await check()).problem).toBe('Which repositories the App is on couldn’t be asked: GitHub answered 404: Not Found')
  expect((await check()).repositories).toEqual(['acme/app'])
  delete s.hub.state.listing
  expect((await check()).problem).toBeUndefined()
  s.hub.state.signIn = 401
  expect((await check()).problem).toBe('GitHub didn’t take the App’s sign-in (GitHub answered 401: No). If this computer’s clock is right, its key was taken away there: disconnect it here, and connect again.')
  const vm = await s.vm('c1')
  await expect(vm.ask()).rejects.toMatchObject({ message: expect.stringContaining('didn’t take the sign-in of acme’s App') })
  delete s.hub.state.signIn
  s.hub.deleteApp()
  expect((await check()).problem).toContain('was deleted there')
  await expect(vm.ask()).rejects.toMatchObject({ message: expect.stringContaining('no longer knows acme’s App') })
}, 40_000)

it('A6: a suspended installation is said, and is on nothing: not in Settings, nor to an agent', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = await start()
  s.hub.install(['acme/app'], { all: true })
  await s.connect()
  await s.view.until((v) => Boolean(v.apps[0]?.all), 'all')
  await s.allow(true)
  const vm = await s.vm('p1')
  const told = () => readFile(join(s.box(vm.id).home, '.agents', 'AGENTS.md'), 'utf8')
  expect(await told()).toContain('acme/app')
  s.hub.suspend()
  await s.daemon.call(METHODS.github)
  expect(s.appOf()).toMatchObject({ repositories: [], problem: 'Its installation is suspended on GitHub.' })
  expect(s.appOf()!.all).toBeUndefined()
  s.machines.show(vm.machine, [])
  await s.daemon.until(async () => !(await told()).includes('acme/app'), 'told')
}, 40_000)

it('A7: an agent is told what Superego gives, not what else is there; and to push only when asked, either way', async () => {
  const s = await start()
  const vm = await s.vm('t1')
  const told = () => readFile(join(s.box(vm.id).home, '.agents', 'AGENTS.md'), 'utf8')
  expect(await told()).toContain('Superego’s GitHub access is off for this VM')
  expect(await told()).not.toMatch(/has no access|can't push|cannot/)
  expect(await told()).toContain('Push or open a pull request only when asked to.')
  await s.ready()
  s.machines.show(vm.machine, [])
  await s.daemon.until(async () => (await told()).includes('acme/app'), 'told')
  expect(await told()).toContain('unless a sign-in of its own is set up here')
  expect(await told()).toContain('Push or open a pull request only when asked to.')
}, 40_000)

it('O5: the page that connects is known to who asked for it alone, and is there once', async () => {
  const s = await start()
  const { url } = await s.daemon.dispatch<{ url: string }>(ACTIONS.githubConnect, {})
  await s.view.until((v) => Boolean(v.connecting), 'connecting')
  const { origin, pathname } = new URL(url)
  const said = JSON.stringify([s.view.seen, await s.daemon.call('action.log', {})])
  expect(said).not.toContain(origin)
  expect(said).not.toContain(pathname)
  const first = await fetch(url)
  expect(first.status).toBe(200)
  await first.text()
  const second = await fetch(url)
  expect(second.status).toBe(410)
  expect(await second.text()).not.toContain('manifest')
}, 20_000)
