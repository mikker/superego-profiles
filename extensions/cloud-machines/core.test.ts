// The whole of a thread on a VM with Superego's own core on both sides: home's daemon runs the extension as it is, over
// real links (an `ssh` of the test's own, first on PATH), against the stand-in for Cubicle whose Box has a daemon of its
// own. Started, answered there, put to sleep, written to and woken, archived: its branch here, the VM gone. Every ssh
// is written down with how its Box stood: none may reach for one that's stopped, which would start it at Cubicle.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { testDaemon, type TestDaemon } from 'superego/testing'
import { cloudMachinesExtension } from './daemon.ts'
import type { Engine } from './engine.ts'
import { fakeCubicle, type FakeBox } from './fake-cubicle.ts'
import { ACTIONS, KEY, LABEL } from './shared.ts'
import { API_KEY, at, commit, git, repo } from './test-world.ts'

const cleanups: (() => unknown)[] = []
const path = process.env.PATH
afterEach(async () => {
  process.env.PATH = path
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

type Job = { id: string; token: string; state: string; title: string; detail?: string; choices?: { id: string; label: string }[] }

it('a thread starts on a VM, sleeps, is woken by what’s written to it, and is archived with its branch brought here', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cm-core-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const socks = join(dir, 'boxes')
  await mkdir(socks)
  await writeFile(join(dir, 'ssh'), `#!${process.execPath}
const fs = require('fs')
const target = process.argv.find((a) => a.endsWith('@ssh.cubicle.test'))
if (process.argv.includes('-O') || !target) process.exit(255)
const box = '${socks}/' + target.split('@')[0]
const state = fs.readFileSync(box + '.state', 'utf8')
fs.appendFileSync('${dir}/ssh.log', state + '\\n')
if (state !== 'running') process.exit(255)
const s = require('net').connect(fs.readFileSync(fs.readFileSync(box, 'utf8') + '/test-socket', 'utf8'))
process.stdin.pipe(s); s.pipe(process.stdout); s.on('close', () => process.exit(0)); s.on('error', () => process.exit(1))
`, { mode: 0o755 })
  process.env.PATH = `${dir}:${path}`
  process.env.ELECTRON_RUN_AS_NODE = '1'

  // One app at both ends, as a VM runs the Superego this computer does: only its own home may put it to rest.
  const app = { appId: 'cmcore' }
  const daemons = new Map<string, TestDaemon>()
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
      'install-superego.sh': () => 0,
      'activate.sh': async (box) => {
        const daemon = await testDaemon({ ...app, model: 'echo' })
        daemons.set(box.id, daemon)
        cleanups.push(() => daemon.close())
        await writeFile(join(socks, box.id), daemon.dataDir)
        return 0
      },
      'join.sh': async (box) => { await daemons.get(box.id)!.dispatch('project.join', JSON.parse(await readFile(join(box.home, '.superego-cloud', 'join.json'), 'utf8'))); return 0 },
      'quiet.sh': () => 0, 'revive.sh': () => 0, 'keep-awake.sh': () => 0,
    },
  })
  cleanups.push(() => fake.close())
  // Pausing a Box ends its connections, as its state says; the shim reads it.
  const follow = setInterval(() => { for (const b of fake.boxes.values() as Iterable<FakeBox>) void writeFile(join(socks, `${b.id}.state`), b.state) }, 5)
  cleanups.push(() => clearInterval(follow))

  const superego = await repo({ 'package.json': '{}' })
  const farm = await repo({ 'README.md': '# farm' })
  let engine!: Engine
  const home = await testDaemon({
    ...app, model: 'echo',
    // It reaches machines at all once it's given one.
    reaches: [{ label: 'other', daemon: await (async () => { const d = await testDaemon({ ...app, model: 'echo' }); cleanups.push(() => d.close()); return d })() }],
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
  // Not once reached for while it was stopped.
  expect(new Set((await readFile(join(dir, 'ssh.log'), 'utf8')).trim().split('\n'))).toEqual(new Set(['running']))
  expect(box.labels[LABEL]).toBeTruthy()
}, 120_000)
