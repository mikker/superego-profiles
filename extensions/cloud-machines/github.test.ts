// GitHub access for VMs, as this computer decides it (github.ts), against a stand-in for GitHub (fake-github.ts) and for
// the core (test-world.ts): the App made in a browser and kept, a project's switch, what a VM that asks gets and what it
// never does, and every token revoked where it should be. How a VM asks, and what git and gh do with it: github-vm.test.ts.
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Json } from 'superego'
import { fakeGitHub, type FakeGitHub } from './fake-github.ts'
import { repositoryOf } from './github-app.ts'
import { QUESTION } from './github.ts'
import { ACTIONS, GITHUB, KEY, METHODS, type GitHubProject, type GitHubView } from './shared.ts'
import { fakeJob, git, idle, repo, world, type World } from './test-world.ts'

const fakes: FakeGitHub[] = []
afterEach(async () => { for (const fake of fakes.splice(0)) await fake.close(); vi.restoreAllMocks() })

type Answer = { token: string; expires: number; repository: string }
/** A world with GitHub in it, its project `acme/app`'s. */
async function start(options: Parameters<typeof world>[0] = {}, repositories?: string[]) {
  const hub = await fakeGitHub(repositories ? { repositories } : {})
  fakes.push(hub)
  const w = await world({ ...options, github: { hosts: hub.hosts, timing: { lookEvery: 30, retryRevoke: 50, connectFor: 5_000 } } })
  await git(w.app, 'remote', 'add', 'origin', 'git@github.com:acme/app.git')
  await w.daemon.until(() => Boolean(w.machines.state.owner), 'owned')
  const view = await w.daemon.watch<GitHubView>(GITHUB)
  /** An account's App as it's shown. */
  const appOf = (owner = 'acme') => view.value.apps.find((a) => a.owner === owner)
  const allow = (on: boolean, project = w.project.id) => w.daemon.dispatch(ACTIONS.githubAllow, { project, on })
  return {
    ...w, w, hub, view, appOf, allow,
    of: (project = w.project.id) => w.daemon.call<GitHubProject>(METHODS.githubProject, { id: project }),
    async connect(organization?: string) {
      const { url } = await w.daemon.dispatch<{ url: string }>(ACTIONS.githubConnect, organization ? { organization } : {})
      return hub.confirm(url)
    },
    /** Connected, installed on `on`, and the project switched on. */
    async ready(on = ['acme/app']) {
      hub.install(on)
      await this.connect()
      await view.until((v) => Boolean(v.apps[0]?.repositories?.length), 'installed')
      await allow(true)
    },
    /** A VM of the project's, up: `ask` as it would over its link. */
    async vm(id: string, project = w.project.id) {
      const begin = await w.start(id, 'Fix the dates', { project })
      const { machine } = await w.engine().prepare('cubicle', begin, { size: 'small' }, fakeJob(begin.id).job)
      const record = w.engine().kept().machines.find((m) => m.link === machine)!
      return { machine, id: record.id, record, ask: (params?: Json, name = QUESTION, signal = AbortSignal.timeout(15_000)) => w.engine().owner.asked(machine, { name, ...(params !== undefined ? { params } : {}) }, { signal }) as Promise<Answer> }
    },
  }
}

it('knows a repository on github.com by any address git has for it, and no other', () => {
  for (const url of ['https://github.com/acme/app.git', 'https://github.com/acme/app', 'git@github.com:acme/app.git', 'ssh://git@github.com/acme/app.git', 'https://x:y@github.com/acme/app/', 'ssh://git@ssh.github.com:443/acme/app.git', 'ssh://git@github.com:22/acme/app.git']) expect(repositoryOf(url), url).toBe('acme/app')
  for (const url of ['', '/srv/git/app.git', 'https://gitlab.com/acme/app.git', 'https://github.com.evil.example/acme/app', 'https://evil.example/github.com/acme/app', 'git@github.com-work:acme/app.git', 'https://github.com/acme', 'https://github.com/acme/app/tree/main', 'https://github.com/acme/..']) expect(repositoryOf(url), url).toBeUndefined()
})

it('makes a private App with the least there is, by a page of this computer’s that only its own answer passes', async () => {
  const s = await start()
  expect(s.view.value).toEqual({ apps: [], projects: [] })
  const { url } = await s.daemon.dispatch<{ url: string }>(ACTIONS.githubConnect, {})
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32}$/)
  await s.view.until((v) => v.connecting?.url === url, 'connecting')
  const origin = new URL(url).origin
  // Not found by guessing, nor under another name.
  expect((await fetch(`${origin}/`)).status).toBe(404)
  // Someone else's answer, or one without its state: refused, and the right one is still waited for.
  for (const alter of [(back: string) => back.replace(/state=.*/, 'state=made-up'), (back: string) => back.replace(/&state=.*/, '')]) expect((await s.hub.confirm(url, alter)).response.status).toBe(400)
  expect(s.view.value.apps).toEqual([])

  const { manifest, back, response } = await s.hub.confirm(url)
  expect(manifest).toMatchObject({ public: false, default_events: [], redirect_url: `${origin}/made` })
  expect(manifest.default_permissions).toEqual({ contents: 'write', pull_requests: 'write', metadata: 'read', checks: 'read', actions: 'read', statuses: 'read' })
  expect(manifest.hook_attributes).toBeUndefined()
  expect(manifest.name.length).toBeLessThanOrEqual(34)
  // On to where it's put on repositories; and the address is gone.
  expect(response.status).toBe(303)
  expect(response.headers.get('location')).toBe(`${s.hub.base}/apps/${manifest.name}/installations/new`)
  await expect(fetch(back)).rejects.toThrow()
  await s.view.until((v) => v.apps[0]?.owner === 'acme' && !v.connecting, 'connected')
  await expect(s.daemon.dispatch(ACTIONS.githubConnect, {})).rejects.toThrow('Your own account is connected already')
  // Put on two repositories, it says so by itself.
  expect(s.appOf()?.repositories ?? []).toEqual([])
  s.hub.install(['acme/app', 'acme/other'])
  await s.view.until((v) => v.apps[0]?.repositories?.length === 2, 'its repositories')
  expect(s.appOf()!.repositories).toEqual(['acme/app', 'acme/other'])
  // What it was asked with to list them is over.
  await s.daemon.until(() => s.hub.good().length === 0, 'nothing left')
}, 30_000)

it('gives up on an App that isn’t confirmed, its address gone; and says one GitHub doesn’t hand over', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = await start()
  const { url } = await s.daemon.dispatch<{ url: string }>(ACTIONS.githubConnect, {})
  // Begun again, the first page is over.
  const { url: second } = await s.daemon.dispatch<{ url: string }>(ACTIONS.githubConnect, {})
  await expect(fetch(url)).rejects.toThrow()
  await s.daemon.dispatch(ACTIONS.githubCancel, {})
  await expect(fetch(second)).rejects.toThrow()
  await s.view.until((v) => !v.connecting, 'given up')
  const { url: third } = await s.daemon.dispatch<{ url: string }>(ACTIONS.githubConnect, {})
  const { response, text } = await s.hub.confirm(third, (back) => back.replace(/code=\w+/, 'code=gone'))
  expect(response.status).toBe(502)
  expect(text).toContain('GitHub answered 404')
  await s.view.until((v) => v.problem === 'Your account isn’t connected: GitHub answered 404: Not Found', 'said')
  expect(s.view.value.apps).toEqual([])
}, 30_000)

it('is switched on for a project by the user alone, once nothing stands in its way', async () => {
  const s = await start()
  expect(await s.of()).toEqual({ on: false, repository: 'acme/app', missing: 'GitHub isn’t connected for acme.', fix: { label: 'Connect acme', connect: { owner: 'acme' } } })
  await expect(s.allow(true)).rejects.toThrow('GitHub isn’t connected for acme.')
  s.hub.install(['acme/other'])
  await s.connect()
  await s.view.until((v) => Boolean(v.apps[0]?.repositories?.length), 'installed')
  expect(await s.of()).toMatchObject({ missing: 'The App isn’t on acme/app.', fix: { label: 'Add it on GitHub', url: s.appOf()!.install } })
  await expect(s.allow(true)).rejects.toThrow('The App isn’t on acme/app.')
  s.hub.install(['acme/app'])
  expect(await s.of()).toEqual({ on: false, repository: 'acme/app' })
  // Not an agent's to turn on, nor an extension's, nor any setting's.
  for (const caller of [{ from: '7' }, { extension: 'someone' }]) {
    for (const [method, params] of [[ACTIONS.githubAllow, { project: s.project.id, on: true }], [ACTIONS.githubConnect, {}], [ACTIONS.githubDisconnect, { owner: 'acme' }], [ACTIONS.githubOn, { id: 'x', project: s.project.id, on: true }]] as const) await expect(s.daemon.call('relay.as', { caller, method, params })).rejects.toMatchObject({ kind: 'consent' })
  }
  await s.allow(true)
  expect(await s.of()).toEqual({ on: true, repository: 'acme/app' })
  await s.view.until((v) => v.projects.length === 1, 'on')
  // Elsewhere, or somebody else's.
  await git(s.app, 'remote', 'set-url', 'origin', 'https://gitlab.com/acme/app.git')
  expect((await s.of()).missing).toBe('Its origin isn’t a repository on github.com.')
  await git(s.app, 'remote', 'set-url', 'origin', 'https://github.com/globex/app.git')
  expect(await s.of()).toMatchObject({ missing: 'GitHub isn’t connected for globex.', fix: { label: 'Connect globex', connect: { owner: 'globex', organization: true } } })
  // Another person's: their account isn't the user's to connect, once theirs is.
  await git(s.app, 'remote', 'set-url', 'origin', 'https://github.com/mallory/app.git')
  expect(await s.of()).toEqual({ on: true, repository: 'mallory/app', missing: 'It’s in mallory’s own account, which only they can connect.' })
}, 30_000)

it('gives a VM a token for its own project’s repository alone, whatever it says; the same until near its end', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = await start()
  const other = await repo({ 'README.md': '# other' })
  await git(other, 'remote', 'add', 'origin', 'https://github.com/acme/other.git')
  const project = await s.daemon.dispatch<{ id: string }>('project.create', { path: other, name: 'Other' })
  const vm = await s.vm('g1')
  // Nothing yet: off, then not connected.
  await expect(vm.ask()).rejects.toMatchObject({ kind: 'off', message: 'GitHub access is off for Acme App: turn it on in its project settings, on your computer.' })
  await s.ready(['acme/app', 'acme/other'])
  const got = await vm.ask({ repository: 'Acme/App' })
  const its = s.hub.tokens.get(got.token)!
  expect(its).toMatchObject({ repositories: ['acme/app'], permissions: { contents: 'write', pull_requests: 'write', metadata: 'read', checks: 'read', actions: 'read', statuses: 'read' } })
  expect(got).toEqual({ token: its.token, expires: Math.floor(its.expiresAt / 1000), repository: 'acme/app' })
  expect((await vm.ask()).token).toBe(got.token)
  // Another repository the App is on, another project's (off, then on), and what isn't one.
  await expect(vm.ask({ repository: 'acme/secret' })).rejects.toMatchObject({ kind: 'not_allowed', message: 'This VM’s GitHub access is for acme/app alone, not acme/secret.' })
  await expect(vm.ask({ repository: 'acme/other' })).rejects.toMatchObject({ kind: 'not_allowed' })
  await s.allow(true, project.id)
  await expect(vm.ask({ repository: 'acme/other' })).rejects.toMatchObject({ kind: 'not_allowed' })
  await expect(vm.ask({ repository: 'acme/other', project: project.id, machine: 'link-2' })).rejects.toMatchObject({ kind: 'not_allowed' })
  for (const repository of ['app', 'acme/app/x', '', 7, ['acme/app']]) await expect(vm.ask({ repository } as Json)).rejects.toMatchObject({ kind: 'invalid_params' })
  await expect(vm.ask({}, 'cloud-machines.key')).rejects.toMatchObject({ kind: 'unknown' })
  // The other project's VM has its own, and only that.
  const second = await s.vm('g2', project.id)
  s.rec(second.id).project!.source = other
  expect((await second.ask()).repository).toBe('acme/other')
  await expect(second.ask({ repository: 'acme/app' })).rejects.toMatchObject({ kind: 'not_allowed' })
  expect(s.hub.given().every((t) => t.repositories.length === 1)).toBe(true)
  // Near its end, another.
  its.expiresAt = Date.now() + 60_000
  s.hub.state.life = 11 * 60_000
  await s.engine().owner.stop(vm.machine)
  await s.engine().owner.start(vm.machine)
  const short = await vm.ask()
  s.hub.state.life = 3600_000
  vi.useFakeTimers({ now: Date.now() + 2 * 60_000, toFake: ['Date'] })
  try { expect((await vm.ask()).token).not.toBe(short.token) } finally { vi.useRealTimers() }
  await rm(other, { recursive: true, force: true })
}, 60_000)

it('asks GitHub each time whether the App is still on it: taken off, suspended or deleted, it’s over at once', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = await start()
  await s.ready()
  const vm = await s.vm('i1')
  await vm.ask()
  s.hub.suspend()
  await expect(vm.ask()).rejects.toMatchObject({ kind: 'not_installed', message: expect.stringContaining('suspended on acme/app') })
  s.hub.suspend(false)
  const again = await vm.ask()
  s.hub.uninstall()
  await expect(vm.ask()).rejects.toMatchObject({ kind: 'not_installed', message: 'The GitHub App isn’t installed on acme/app: add it in Settings → Cloud machines, on your computer.' })
  s.hub.install(['acme/app'])
  expect(s.hub.tokens.get(again.token)!.revoked).toBe(true)
  expect((await vm.ask()).token).not.toBe(again.token)
  // GitHub gives more than was asked for: not used, and revoked.
  await s.engine().owner.stop(vm.machine)
  s.hub.install(['acme/app', 'acme/secret'])
  s.hub.state.widen = true
  await expect(vm.ask()).rejects.toThrow('wasn\'t for acme/app alone')
  expect([...s.hub.tokens.values()].at(-1)!.revoked).toBe(true)
  s.hub.state.widen = false
  s.hub.state.down = true
  await expect(vm.ask()).rejects.toThrow("GitHub couldn't be reached")
  s.hub.state.down = false
  s.hub.deleteApp()
  await expect(vm.ask()).rejects.toMatchObject({ kind: 'not_connected', message: expect.stringContaining('no longer knows acme’s App') })
  await s.daemon.call(METHODS.github)
  await s.view.until((v) => /was deleted there/.test(v.apps[0]?.problem ?? ''), 'said')
}, 60_000)

it('takes a token back as the VM sleeps, by us or by itself, as it’s deleted or let go of, as the switch goes off, as GitHub is disconnected, and as Superego stops', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = await start()
  await s.ready()
  const works = () => s.hub.given().filter((t) => !t.revoked).length
  const vm = await s.vm('r1')
  const again = async () => { await s.machines.core.wake(vm.machine); await vm.ask(); expect(works()).toBe(1) }
  await vm.ask()
  // Asleep, as the core puts it there.
  await s.engine().owner.stop(vm.machine)
  expect(works()).toBe(0)
  // Asleep by itself.
  await again()
  s.box(vm.id).state = 'paused'
  await s.machines.core.look(vm.machine)
  await s.engine().tick()
  expect(works()).toBe(0)
  // Switched off, for this project.
  await again()
  await s.allow(false)
  expect(works()).toBe(0)
  await expect(vm.ask()).rejects.toMatchObject({ kind: 'off' })
  await s.allow(true)
  // One that's being made as it's let go of, or switched off, is revoked as it comes, and never answered.
  for (const cut of [() => s.engine().owner.stop(vm.machine), async () => { await s.allow(false); await s.allow(true) }]) {
    await s.machines.core.wake(vm.machine)
    let go!: () => void
    s.hub.state.hold = new Promise<void>((resolve) => { go = resolve })
    const made = s.hub.given().length
    const asking = vm.ask().then(() => 'answered', (error: { kind: string }) => error.kind)
    await s.daemon.until(() => s.hub.seen.at(-1)?.path.endsWith('access_tokens') === true, 'being made')
    await cut()
    go()
    delete s.hub.state.hold
    expect(await asking).toBe('off')
    expect(s.hub.given().length).toBe(made + 1)
    expect(works()).toBe(0)
  }
  // One that can't be revoked now is said, and tried again until it is.
  await again()
  s.hub.state.revokeFails = true
  await s.engine().owner.stop(vm.machine)
  await s.view.until((v) => /couldn’t be revoked yet/.test(v.problem ?? ''), 'said')
  s.hub.state.revokeFails = false
  await s.daemon.until(() => works() === 0, 'revoked')
  await s.view.until((v) => !v.problem, 'no longer said')
  // Deleted.
  await again()
  await s.machines.core.delete(vm.machine)
  expect(works()).toBe(0)
  // Its Box gone, and let go of here.
  const second = await s.vm('r2')
  await second.ask()
  s.fake.boxes.delete(s.box(second.id).id)
  s.machines.links.delete(second.machine)
  await s.engine().tick()
  await s.daemon.until(() => works() === 0, 'let go of')
  // Superego stops: nothing would know it after.
  const third = await s.vm('r3')
  await third.ask()
  expect(works()).toBe(1)
  await s.daemon.restart()
  expect(works()).toBe(0)
  // GitHub disconnected: the tokens, the key, and the switches.
  const { machine } = s.engine().kept().machines.map((m) => ({ machine: m.link! }))[0]!
  await s.daemon.until(() => Boolean(s.machines.state.owner), 'owned again')
  await s.engine().owner.asked(machine, { name: QUESTION }, { signal: AbortSignal.timeout(5_000) })
  expect(works()).toBe(1)
  await s.daemon.dispatch(ACTIONS.githubDisconnect, { owner: 'acme' })
  expect(works()).toBe(0)
  await s.view.until((v) => !v.apps.length && !v.projects.length, 'disconnected')
  await expect(s.engine().owner.asked(machine, { name: QUESTION }, { signal: AbortSignal.timeout(5_000) })).rejects.toMatchObject({ kind: 'off' })
  expect(await s.of()).toMatchObject({ on: false, missing: 'GitHub isn’t connected for acme.' })
}, 90_000)

it('gives a kept VM what the user said it may have, of several projects: it chooses among those, and adds none', async () => {
  const s = await start()
  const other = await repo({ 'README.md': '# other' })
  await git(other, 'remote', 'add', 'origin', 'https://github.com/acme/other.git')
  const project = await s.daemon.dispatch<{ id: string }>('project.create', { path: other, name: 'Other' })
  await s.ready(['acme/app', 'acme/other', 'acme/secret'])
  const { id } = await s.create({ name: 'beefy' })
  const { link } = await s.until(id, (m) => m.shown === 'awake', 'awake')
  const ask = (repository?: string) => s.engine().owner.asked(link!, { name: QUESTION, params: repository ? { repository } : {} }, { signal: AbortSignal.timeout(5_000) }) as Promise<Answer>
  await s.allow(true, project.id)
  // It has that project there, for all it says: not given it here, it's refused.
  await expect(ask('acme/other')).rejects.toMatchObject({ kind: 'not_allowed' })
  await s.daemon.dispatch(ACTIONS.githubOn, { id, project: project.id, on: true })
  expect(s.machine(id)?.github ?? (await s.until(id, (m) => Boolean(m.github), 'said')).github).toEqual([project.id])
  expect((await ask('acme/other')).repository).toBe('acme/other')
  expect((await ask('acme/app')).repository).toBe('acme/app')
  await expect(ask('acme/secret')).rejects.toMatchObject({ message: 'This VM’s GitHub access is for acme/app and acme/other alone, not acme/secret.' })
  await expect(ask()).rejects.toMatchObject({ kind: 'which', message: expect.stringContaining('acme/app and acme/other') })
  // The project's own switch counts all the same.
  await s.allow(false, project.id)
  await expect(ask('acme/other')).rejects.toMatchObject({ kind: 'not_allowed' })
  expect((await ask()).repository).toBe('acme/app')
  await s.allow(true, project.id)
  await s.daemon.dispatch(ACTIONS.githubOn, { id, project: project.id, on: false })
  await expect(ask('acme/other')).rejects.toMatchObject({ kind: 'not_allowed' })
  // A thread's own VM is for its project alone.
  const vm = await s.vm('k1')
  await expect(s.daemon.dispatch(ACTIONS.githubOn, { id: vm.id, project: project.id, on: true })).rejects.toThrow(/isn’t a machine you keep/)
  await rm(other, { recursive: true, force: true })
}, 60_000)

it('makes an App in an organization the user owns, each account with its own, picked by whose the repository is', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = await start()
  const other = await repo({ 'README.md': '# other' })
  await git(other, 'remote', 'add', 'origin', 'git@github.com:Globex/App.git')
  const project = await s.daemon.dispatch<{ id: string }>('project.create', { path: other, name: 'Other' })
  await s.ready(['acme/app', 'acme/other'])
  s.hub.install(['globex/app', 'globex/other'])
  // The user's own App is nothing to the organization's.
  expect(await s.of(project.id)).toEqual({ on: false, repository: 'Globex/App', missing: 'GitHub isn’t connected for Globex.', fix: { label: 'Connect Globex', connect: { owner: 'Globex', organization: true } } })
  await expect(s.allow(true, project.id)).rejects.toThrow('GitHub isn’t connected for Globex.')

  const { action, response } = await s.connect('Globex')
  expect(action).toMatch(new RegExp(`^${s.hub.base}/organizations/globex/settings/apps/new\\?state=`))
  expect(response.status).toBe(303)
  await s.view.until((v) => v.apps.length === 2 && v.apps.every((a) => a.repositories?.length), 'both')
  expect(s.view.value.apps.map((a) => [a.owner, a.organization ?? false, a.repositories])).toEqual([['acme', false, ['acme/app', 'acme/other']], ['globex', true, ['globex/app', 'globex/other']]])
  expect(s.appOf('globex')!.settings).toContain('/organizations/globex/settings/apps/')
  expect(s.appOf()!.settings).not.toContain('/organizations/')
  await expect(s.connect('GLOBEX')).rejects.toThrow('globex is connected already')

  // Each VM's token by the App of its repository's owner, for that one repository.
  await s.allow(true, project.id)
  const mine = await s.vm('o1'), theirs = await s.vm('o2', project.id)
  s.rec(theirs.id).project!.source = other
  const appOf = (token: string) => s.hub.apps.find((a) => a.id === s.hub.tokens.get(token)!.app)!.owner
  const [first, second] = [await mine.ask(), await theirs.ask()]
  expect([first.repository, appOf(first.token), second.repository.toLowerCase(), appOf(second.token)]).toEqual(['acme/app', 'acme', 'globex/app', 'globex'])
  expect(s.hub.given().every((t) => t.repositories.length === 1)).toBe(true)
  for (const repository of ['globex/app', 'globex/other']) await expect(mine.ask({ repository })).rejects.toMatchObject({ kind: 'not_allowed' })
  await expect(theirs.ask({ repository: 'acme/app' })).rejects.toMatchObject({ kind: 'not_allowed' })
  // A kept one of both has each by its own.
  const { id } = await s.create({ name: 'both' })
  const { link } = await s.until(id, (m) => m.shown === 'awake', 'awake')
  await s.daemon.dispatch(ACTIONS.githubOn, { id, project: project.id, on: true })
  for (const repository of ['acme/app', 'globex/app']) expect(appOf((await s.engine().owner.asked(link!, { name: QUESTION, params: { repository } }, { signal: AbortSignal.timeout(5_000) }) as Answer).token)).toBe(repository.split('/')[0])

  // One disconnected: its tokens, key and switches; the other's as it was.
  await s.daemon.dispatch(ACTIONS.githubDisconnect, { owner: 'globex' })
  expect(s.view.value.apps.map((a) => a.owner)).toEqual(['acme'])
  expect(s.view.value.projects).toEqual([s.project.id])
  expect(s.hub.good().filter((t) => appOf(t.token) === 'globex')).toEqual([])
  await expect(theirs.ask()).rejects.toMatchObject({ kind: 'off' })
  expect((await mine.ask()).repository).toBe('acme/app')
  await expect(s.daemon.dispatch(ACTIONS.githubDisconnect, { owner: 'globex' })).rejects.toThrow('GitHub isn’t connected for globex')
  // Both are there after Superego starts again, by the keys kept.
  await s.connect('globex')
  await s.daemon.restart()
  await s.view.until((v) => v.apps.length === 2 && v.apps.every((a) => a.repositories?.length && !a.problem), 'both again')
  await rm(other, { recursive: true, force: true })
}, 90_000)

it('says who can make an App in an organization, as GitHub says nothing back to one who can’t', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const s = await start()
  const connect = (organization: string) => s.daemon.dispatch<{ url: string }>(ACTIONS.githubConnect, { organization })
  await expect(connect('nobody')).rejects.toThrow('There’s no nobody on GitHub.')
  await expect(connect('mallory')).rejects.toThrow('mallory is a person’s account, not an organization.')
  for (const name of ['', 'a/b', '../settings', 'x'.repeat(40), '-a']) await expect(connect(name)).rejects.toMatchObject({ kind: 'invalid_params' })
  const { url } = await connect('initech')
  const who = 'Only initech’s owners, and those they let manage all its GitHub Apps, can make one there.'
  expect(s.view.value.connecting).toMatchObject({ url, organization: 'initech', who })
  // Said on the way there too, where the user is looking.
  expect(await (await fetch(url)).text()).toContain(who)
  await expect(s.hub.confirm(url)).rejects.toThrow('GitHub said 404')
  // Still waited for: it may be made by signing in as another. Given up in time, that's said.
  await s.view.until((v) => Boolean(v.problem), 'given up', 10_000)
  expect(s.view.value.problem).toBe(`initech isn’t connected: it wasn’t confirmed on GitHub in time. ${who}`)
  expect(s.view.value.apps).toEqual([])
  // Made in another account than was asked for: not taken for it.
  const again = await s.daemon.dispatch<{ url: string }>(ACTIONS.githubConnect, { organization: 'globex' })
  s.hub.state.makesIn = 'acme'
  const { response, text } = await s.hub.confirm(again.url)
  expect(response.status).toBe(502)
  expect(text).toContain('was made in acme, not globex')
  expect(s.view.value.apps).toEqual([])
}, 30_000)

/** Every file under `dir`, whatever it is. */
async function everything(dir: string): Promise<[string, string][]> {
  const found: [string, string][] = []
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...await everything(path))
    else if (entry.isFile()) found.push([path, await readFile(path, 'latin1').catch(() => '')])
  }
  return found
}

it('leaves the key and the tokens nowhere: no file here or on a VM, template, log, record, value, action or command', async () => {
  const said = (['error', 'warn', 'log', 'info'] as const).map((say) => vi.spyOn(console, say).mockImplementation(() => {}))
  const s = await start()
  await s.ready()
  s.hub.install(['globex/app'])
  await s.connect('globex')
  await s.view.until((v) => Boolean(v.apps[1]?.repositories?.length), 'the organization’s')
  const settings = await s.daemon.call('settings.watch')
  const vm = await s.vm('s1')
  const second = await s.start('s2')
  await s.engine().prepare('cubicle', second, { size: 'small', saveTemplate: true }, fakeJob(second.id).job)
  await vm.ask()
  s.machines.show(vm.machine, [idle('12')])
  await expect(vm.ask({ repository: 'acme/secret' })).rejects.toThrow()
  s.hub.state.revokeFails = true
  await s.engine().owner.stop(vm.machine)
  await s.view.until((v) => Boolean(v.problem), 'said')
  s.hub.state.revokeFails = false
  const secrets = [...s.hub.apps.flatMap((app) => [app.key, app.key.split('\n')[5]!]), 'a-client-secret', ...s.hub.tokens.keys(), ...[...s.hub.tokens.keys()].map((t) => t.split('.')[1]!)]
  expect(s.hub.given().length).toBeGreaterThan(0)
  expect(s.hub.apps).toHaveLength(2)
  const files = [...await everything(s.daemon.dataDir), ...await everything(s.fake.root)]
  const words: [string, string][] = [
    ...files,
    ['requests to Cubicle', JSON.stringify(s.fake.seen)], ['commands there', JSON.stringify([...s.fake.commands.values()].map((c) => [c.argv, Buffer.concat(c.out).toString()]))],
    ['console', JSON.stringify(said.map((spy) => spy.mock.calls))], ['the page', JSON.stringify(s.overview.seen)], ['GitHub’s value', JSON.stringify(s.view.seen)],
    ['actions', JSON.stringify(await s.daemon.call('action.log', {}))], ['settings', JSON.stringify([settings, await s.daemon.call('settings.watch')])], ['extensions', JSON.stringify(await s.daemon.call('extension.inspect', {}))],
    ['the core', JSON.stringify(s.machines.calls)],
  ]
  // What there is to look through is really there.
  expect(files.some(([path]) => path.endsWith('github.json'))).toBe(true)
  expect(files.some(([path, text]) => path.includes('snap-') && text.includes('Rails') === false)).toBe(true)
  for (const [where, text] of words) for (const secret of secrets) expect(text.includes(secret), `${where} has ${secret.slice(0, 24)}…`).toBe(false)
  // The key: only where Superego keeps secrets, which says no more than that it's set.
  for (const owner of ['acme', 'globex']) expect(JSON.stringify(await s.daemon.call('settings.watch'))).toContain(`${KEY.githubKey}.${owner}`)
}, 60_000)
