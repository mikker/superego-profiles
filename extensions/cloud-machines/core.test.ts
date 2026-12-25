// The whole of a thread on a VM with Superego's own core on both sides: home's daemon runs the extension as it is, over
// a real link, against the stand-in for Cubicle whose Box has a daemon of its
// own. Started, answered there, put to sleep, written to and woken, archived: its branch here, the VM gone. Each time
// it's reached for, how its Box stood is written down: never stopped, or Cubicle's gateway would start it.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { testDaemon, type TestDaemon } from 'superego/testing'
import { cloudMachinesExtension } from './daemon.ts'
import type { Engine } from './engine.ts'
import { fakeCubicle } from './fake-cubicle.ts'
import { ACTIONS, KEY, LABEL } from './shared.ts'
import { API_KEY, at, commit, git, installGh, repo, still } from './test-world.ts'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

type Job = { id: string; token: string; state: string; title: string; detail?: string; choices?: { id: string; label: string }[] }

it('a thread starts on a VM, sleeps, is woken by what’s written to it, and is archived with its branch brought here', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cm-core-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const daemons = new Map<string, TestDaemon>()
  const reached: string[] = []
  const fake = await fakeCubicle({
    key: API_KEY,
    scripts: {
      'install-base.sh': async (box) => {
        const there = join(box.home, '.superego-cloud', 'superego')
        await mkdir(there, { recursive: true })
        await git(there, 'init', '-q', '-b', 'main')
        await git(there, 'config', 'receive.denyCurrentBranch', 'updateInstead')
        return 0
      },
      'install-superego.sh': () => 0, 'install-gh.sh': installGh,
      'activate.sh': async (box) => {
        const daemon = await testDaemon({ model: 'echo' })
        daemons.set(box.id, daemon)
        cleanups.push(() => daemon.close())
        return 0
      },
      'join.sh': async (box) => { await daemons.get(box.id)!.dispatch('project.join', JSON.parse(await readFile(join(box.home, '.superego-cloud', 'join.json'), 'utf8'))); return 0 },
      'quiet.sh': () => 0, 'still.py': still, 'revive.sh': () => 0, 'keep-awake.sh': () => 0,
    },
  })
  cleanups.push(() => fake.close())
  const superego = await repo({ 'package.json': '{}' })
  const farm = await repo({ 'README.md': '# farm' })
  let engine!: Engine
  const home = await testDaemon({
    model: 'echo',
    // As over ssh, to the Box at that address: each time it's reached for, how that Box stood.
    owned: (target) => daemons.get(target.split('@')[0]!),
    linked: (target) => { reached.push(fake.boxes.get(target.split('@')[0]!)?.state ?? 'gone') },
    extensions: [cloudMachinesExtension({
      superegoUrl: superego, cubicle: { base: fake.base, pollMs: 10, homeOf: fake.homeOf }, knownHosts: join(dir, 'known_hosts'),
      host: { gitUrl: (box, folder) => join(box.home, folder) }, timing: { tickMs: 100, pollMs: 20, idleMs: 60_000, graceMs: 0 },
      engine: (e) => { engine = e },
    })],
  })
  cleanups.push(() => home.close())
  await home.setSecret(KEY.cubicle, API_KEY)
  await home.dispatch('settings.set', { key: KEY.fromSource, value: true })
  await home.dispatch('settings.set', { key: KEY.superego, value: superego })
  await home.dispatch('project.create', { path: farm, name: 'Farm' })
  const jobs = await home.watch<Record<string, Job>>('jobs')
  const said = () => JSON.stringify({ jobs: jobs.value, machines: engine.kept().machines.map((m) => [m.phase, m.error]) })

  await home.until(async () => (await home.dispatch<{ id: string }[]>('place.list', { cwd: farm })).some((p) => p.id === 'cloud-machines.cubicle'), 'the place offered')
  const start = await home.call<ThreadInfo>('thread.start', { cwd: farm, title: 'Feed them', prompt: 'hello there', place: 'cloud-machines.cubicle', requestId: 'r-1' })
  expect(start.id).toMatch(/^start\./)
  let last = ''
  let where: { machine: string; thread: string } | undefined
  await home.until(async () => {
    const failed = Object.values(jobs.value ?? {}).find((j) => j.state === 'failed')
    if (failed) throw new Error(`${failed.title}: ${failed.detail}`)
    where = await home.dispatch<typeof where | null>('thread.where', { machine: 'local', thread: start.id }).catch((e: Error) => { last = e.message; return undefined }) ?? undefined
    return Boolean(where) && where!.machine !== 'local'
  }, 'the thread there', 40_000).catch((error: Error) => { throw new Error(`${error.message}: ${last} ${JSON.stringify(where)} ${said()}`) })
  const { machine, thread } = where!
  const entry = async () => (await home.call<{ id: string; state: string; thread?: string; owner?: string; error?: string; sleep?: { problem?: string } }[]>('machines.watch').catch(() => [])).find?.((m) => m.id === machine)
  const box = [...fake.boxes.values()][0]!
  const there = join(box.home, 'dev', 'farm')
  const relay = <T>(method: string, params: unknown = {}) => home.call<T>('relay.call', { machine, method, params })
  const read = async () => JSON.stringify(await relay('thread.read', { thread }))
  await home.until(async () => (await read()).includes('hello there') && (await relay<ThreadInfo[]>('thread.list')).find((t) => t.id === thread)?.status.state === 'done', 'answered there')
  expect(await at(there, 'branch', '--show-current')).toBe('feed-them')

  // Work there, then it sleeps: the Box pauses, and nothing reaches for it.
  const work = await commit(there, 'fed.txt')
  const id = engine.kept().machines[0]!.id
  await home.dispatch(ACTIONS.sleep, { id })
  await home.until(() => box.state === 'paused', 'paused')
  await new Promise((r) => setTimeout(r, 300))
  expect(await read()).toContain('hello there')
  expect(box.state).toBe('paused')

  // Written to, it wakes, and what was written goes once.
  await relay('thread.send', { thread, text: 'wake up', requestId: 'm-1' })
  await home.until(() => box.state === 'running', 'woken')
  await home.until(async () => (await read()).split('wake up').length > 1 && (await relay<ThreadInfo[]>('thread.list')).find((t) => t.id === thread)?.status.state === 'done', 'answered again', 20_000)

  // Archived: its branch is here, its conversation too, and the VM gone.
  await writeFile(join(there, 'loose.txt'), 'not committed')
  await relay('thread.archive', { thread })
  await home.until(() => Object.values(jobs.value ?? {}).some((j) => j.state === 'asking'), 'asked').catch((error: Error) => { throw new Error(`${error.message}: ${said()}`) })
  const asking = Object.values(jobs.value!).find((j) => j.state === 'asking')!
  expect(asking.title).toBe('Commit 1 file before archiving?')
  await home.dispatch('job.answer', { job: asking.id, token: asking.token, choice: 'commit' })
  await home.until(() => fake.boxes.size === 0, 'the VM deleted', 30_000).catch((error: Error) => { throw new Error(`${error.message}: ${said()}`) })
  expect(await at(farm, 'merge-base', '--is-ancestor', work, 'feed-them')).toBe('')
  expect(await at(farm, 'show', 'feed-them:loose.txt')).toBe('not committed')
  await home.until(() => engine.kept().machines.length === 0, 'its record gone')
  const archived = await home.call<{ threads?: ThreadInfo[] } | ThreadInfo[]>('thread.archived', {})
  expect(JSON.stringify(archived)).toContain('feed-them is on this computer')
  expect(await entry()).toBeUndefined()

  // Another, archived while it sleeps: its branch came here as it went to sleep, so the VM is deleted as it is.
  const second = await home.call<ThreadInfo>('thread.start', { cwd: farm, title: 'Water them', prompt: 'and there', place: 'cloud-machines.cubicle', requestId: 'r-2' })
  let to: typeof where
  await home.until(async () => { to = await home.dispatch<typeof where | null>('thread.where', { machine: 'local', thread: second.id }) ?? undefined; return Boolean(to) && to!.machine !== 'local' }, 'the second there', 40_000).catch((error: Error) => { throw new Error(`${error.message}: ${said()}`) })
  const at2 = <T>(method: string, params: unknown = {}) => home.call<T>('relay.call', { machine: to!.machine, method, params })
  await home.until(async () => (await at2<ThreadInfo[]>('thread.list')).find((t) => t.id === to!.thread)?.status.state === 'done', 'the second answered')
  const box2 = [...fake.boxes.values()][0]!
  const watered = await commit(join(box2.home, 'dev', 'farm'), 'watered.txt')
  await writeFile(join(box2.home, 'dev', 'farm', 'loose.txt'), 'let go')
  await home.dispatch(ACTIONS.sleep, { id: engine.kept().machines[0]!.id })
  await home.until(() => box2.state === 'paused', 'the second paused')
  expect(await at(farm, 'branch', '--list', 'water-them')).toBe('')
  const [links, asked] = [reached.length, fake.seen.length]
  const steps: string[] = []
  const following = setInterval(() => { for (const j of Object.values(jobs.value ?? {})) steps.push(`${j.title} ${j.detail ?? ''}`) }, 5)
  cleanups.push(() => clearInterval(following))
  await at2('thread.archive', { thread: to!.thread })
  await home.until(() => Object.values(jobs.value ?? {}).some((j) => j.state === 'asking'), 'asked at once').catch((error: Error) => { throw new Error(`${error.message}: ${said()}`) })
  const loose = Object.values(jobs.value!).find((j) => j.state === 'asking')!
  await home.dispatch('job.answer', { job: loose.id, token: loose.token, choice: 'delete' })
  await home.until(() => fake.boxes.size === 0, 'the second deleted', 30_000).catch((error: Error) => { throw new Error(`${error.message}: ${said()}`) })
  expect(reached).toHaveLength(links)
  expect(fake.seen.slice(asked).filter((r) => r.path.endsWith('/start') || r.path.endsWith('/commands'))).toEqual([])
  expect(steps.join('\n')).not.toMatch(/Waking/)
  expect(await at(farm, 'rev-parse', 'water-them')).toBe(watered)
  await home.until(() => engine.kept().machines.length === 0, 'its record gone')
  expect(await at(farm, 'for-each-ref', 'refs/superego/asleep')).toBe('')
  // Not once reached for while it was stopped.
  expect(new Set(reached)).toEqual(new Set(['running']))
  expect(box.labels[LABEL]).toBeTruthy()
}, 120_000)
