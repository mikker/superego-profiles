// What a review of cloud-machines found (the rest; review.test.ts has the first), each shown failing before its fix: Boxes left awake or unrecorded after a
// failure, Run setup again run once, templates lost or deleted for nothing, unlanded work said nowhere, lanes left
// unlandable, a project named Superego, push hooks, credentials in an origin, the ssh host key, states the row didn't
// show, and things that kept a Box awake or blocked for good. Against the stand-in that doesn't flatter: slow and
// failing creates, pending snapshots, reconnects that start a paused Box, a disabled machine's watch hearing nothing.
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { testThread } from 'superego/testing'
import { HOST_KEY } from './fake-cubicle.ts'
import { ACTIONS, KEY, type Before } from './shared.ts'
import { git, idle, repo, SETUP, working, world } from './test-world.ts'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

it('5: a finished lane whose branch isn’t landed holds its machine up (whoever’s lead it is), then lets it sleep, saying so', async () => {
  const w = await world({ idleMs: 100, graceMs: 200, landingMs: 1_500 })
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  w.machines.answers['worktrees.status'] = () => ({ branch: 'superego/fix-dates', path: '/x', removed: false, merged: false, ahead: 1, changes: {} })
  const lane = testThread({ id: 'lane', title: 'Fix the dates', status: { state: 'idle' }, activeAt: 5, parentAt: { machine: 'another-computer', thread: 'lead' } })
  w.machines.show(m.link!, [lane])
  await wait(600)
  expect(w.machine(id)!.shown).toBe('awake')
  await expect(w.daemon.dispatch(ACTIONS.sleep, { id })).rejects.toThrow(/superego\/fix-dates\) waits to be landed/)
  const asleep = await w.until(id, (x) => x.shown === 'asleep', 'asleep once its time is up', 10_000)
  expect(asleep.warnings).toContain('A branch waits to be landed: superego/fix-dates')
}, 30_000)

it('6: says when nothing can run a model there', async () => {
  const w = await world()
  w.machines.answers['agent.models'] = () => ({ models: [] })
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  w.machines.show(m.link!, [])
  await w.until(id, (x) => /No model signed in there/.test(x.warnings.join()), 'said')
}, 30_000)

it('8, 9, 10: a project named Superego, a failing pre-push hook and a token in its origin', async () => {
  const w = await world()
  const other = await repo({ 'README.md': '# superego fork', '.agents/setup': SETUP }, ['.agents/setup'])
  await git(other, 'checkout', '-q', '-b', 'mine')
  await git(other, 'remote', 'add', 'origin', 'https://x-access-token:ghs_SECRET123@github.com/me/superego.git')
  await mkdir(join(other, '.git', 'hooks'), { recursive: true })
  await writeFile(join(other, '.git', 'hooks', 'pre-push'), '#!/bin/sh\necho "lint failed" >&2\nexit 1\n', { mode: 0o755 })
  const project = await w.daemon.dispatch<{ id: string }>('project.create', { path: other, name: 'Superego' })
  const { id } = await w.create({ project: project.id })
  await w.until(id, (x) => x.shown === 'awake', 'awake')
  const home = w.box(id).home
  expect(await readFile(join(home, 'dev', 'superego', 'README.md'), 'utf8')).toBe('# superego fork')
  expect((await git(join(home, 'dev', 'superego'), 'branch', '--show-current')).stdout.trim()).toBe('mine')
  expect((await git(join(home, 'dev', 'superego'), 'remote', 'get-url', 'origin')).stdout.trim()).toBe('https://github.com/me/superego.git')
  expect(await readFile(join(home, 'superego.installed'), 'utf8')).toBe((await git(w.superegoRepo, 'rev-parse', 'HEAD')).stdout)
  expect(JSON.stringify([...w.fake.commands.values()].map((c) => c.argv))).not.toContain('ghs_SECRET123')
}, 30_000)

it('11: pins Cubicle’s ssh host key before connecting, and stops on a different one already there', async () => {
  const w = await world()
  const { id } = await w.create()
  await w.until(id, (x) => x.shown === 'awake', 'awake')
  expect(await readFile(w.knownHosts, 'utf8')).toBe(`ssh.cubicle.test ${HOST_KEY}\n`)
  const other = join(await mkdtemp(join(tmpdir(), 'cm-ssh-')), 'known_hosts')
  await writeFile(other, 'ssh.cubicle.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISomeoneElsesKey\n')
  const w2 = await world({ knownHosts: other })
  const second = await w2.create()
  const m = await w2.until(second.id, (x) => x.shown === 'failed', 'failed')
  expect(m.error).toContain('has a different key for ssh.cubicle.test than Cubicle gives')
  expect(await readFile(other, 'utf8')).toBe('ssh.cubicle.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISomeoneElsesKey\n')
  expect(w2.machines.links.size).toBe(0)
}, 40_000)

it('12: a Box that failed reads as stopped, shows so with Retry (a wake), and a start Cubicle has no room for says that plainly', async () => {
  const w = await world()
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  w.box(id).state = 'failed'
  w.box(id).failure = 'The guest shut down'
  await w.machines.core.look(m.link!)
  expect(w.machines.links.get(m.link!)!.state).toBe('asleep')
  const failed = await w.until(id, (x) => x.shown === 'failed', 'failed')
  expect(failed).toMatchObject({ retry: 'wake', warnings: ['The Box failed: The guest shut down'] })
  w.fake.fault({ route: 'start', status: 503, code: 'capacity' })
  await expect(w.machines.core.wake(m.link!)).rejects.toThrow('Cubicle has no room for it right now: Retry in a few minutes')
  await w.machines.core.wake(m.link!)
  await w.until(id, (x) => x.shown === 'awake', 'awake again')
}, 30_000)

it('13: a snapshot that stays pending is given up on, and someone logged in over ssh holds a Box up', async () => {
  const w = await world({ snapshotMs: 3_000, snapshotWaitMs: 300 })
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake', 20_000)
  expect(m.warnings.join()).toContain('Base template not saved: the snapshot was still pending after 0 minutes')
  await writeFile(join(w.box(id).home, 'who.txt'), 'mikker   pts/0   2026-12-23 01:00 (100.64.0.1)\n')
  w.machines.show(m.link!, [idle('t1')])
  await wait(800)
  await expect(w.daemon.dispatch(ACTIONS.sleep, { id })).rejects.toThrow('Not now: someone is logged in there over ssh')
}, 40_000)

it('sleeps with only the machine’s own console signed in; a terminal left open there over ssh keeps it up, saying so', async () => {
  const w = await world({ idleMs: 300, graceMs: 100 })
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake', 20_000)
  await writeFile(join(w.box(id).home, 'who.txt'), 'mikker   pts/0   2026-12-23 01:00 (100.64.0.1)\n')
  w.machines.show(m.link!, [idle('t1')])
  await w.until(id, (x) => x.warnings.join().includes('Kept awake: someone is logged in there over ssh'), 'says why it stays up')
  await writeFile(join(w.box(id).home, 'who.txt'), '')
  const asleep = await w.until(id, (x) => x.shown === 'asleep', 'asleep once they left')
  expect(asleep.warnings.join()).not.toContain('Kept awake')
}, 40_000)
