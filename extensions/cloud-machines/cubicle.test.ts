// The Cubicle client against the stand-in for its API, and templates' eviction: what's sent (labels, the
// Idempotency-Key, the key only as a bearer token), what's refused, and which snapshots may go when the account's three
// are taken: this extension's own, oldest of the family first; never another's.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { cubicle } from './cubicle.ts'
import { guarded } from './engine.ts'
import { fakeCubicle, type FakeCubicle } from './fake-cubicle.ts'
import { LABEL } from './shared.ts'
import { makeRoom, pick, type Template } from './templates.ts'

const KEY = 'cbk_test_never_said'
let fake: FakeCubicle
beforeEach(async () => { fake = await fakeCubicle({ key: KEY, environments: { app: { A: '1' } } }) })
afterEach(async () => { await fake.close() })
const client = () => cubicle(KEY, { base: fake.base, pollMs: 5, homeOf: fake.homeOf })

it('makes a labelled Box once however often it’s asked with the same key, and lists only those with the label', async () => {
  const c = client()
  const box = { name: 'one', size: 'small', labels: { [LABEL]: 'me' }, environment: 'app', idleSeconds: 300, key: 'k-1' }
  const [a, b] = await Promise.all([c.create(box), c.create(box)])
  expect(a.id).toBe(b.id)
  expect(fake.boxes.size).toBe(1)
  expect(a).toMatchObject({ state: 'running', labels: { [LABEL]: 'me' }, environment: 'app', sshTarget: `${a.id}@ssh.cubicle.test` })
  expect(fake.seen.find((s) => s.method === 'POST')).toMatchObject({ key: 'k-1', body: { name: 'one', baseImage: 'debian-cloud', pauseOnIdleSeconds: 300, labels: { [LABEL]: 'me' } } })
  await fake.addBox({ name: 'superego-trial' })
  await fake.addBox({ name: 'not-mine', labels: { [LABEL]: 'someone' } })
  expect((await c.list({ [LABEL]: 'me' })).map((x) => x.name)).toEqual(['one'])
  expect(await c.environments()).toEqual(['app'])
  expect(await c.limits()).toEqual({ snapshots: 3, sizes: ['small', 'default'] })
})

it('runs a short command and a long one, following its output, and says Cubicle’s words when it refuses, never the key', async () => {
  const c = client()
  const box = await c.create({ name: 'two', size: 'small', labels: {}, idleSeconds: 60, key: 'k-2' })
  expect(await c.exec(box.id, ['sh', '-c', 'echo hi; exit 3'])).toMatchObject({ exitCode: 3, stdout: 'hi\n', state: 'complete' })
  const run = await c.run(box.id, ['sh', '-c', 'echo one; sleep 0.2; echo two'], { timeoutSeconds: 120 })
  let out = ''
  for await (const chunk of c.output(box.id, run.id, 0)) out += Buffer.from(chunk).toString()
  expect(out).toBe('one\ntwo\n')
  expect(await c.command(box.id, run.id)).toMatchObject({ state: 'complete', exitCode: 0 })
  await c.pause(box.id)
  const refused = await c.exec(box.id, ['true']).catch((error: Error) => error)
  expect(String(refused)).toContain('Cubicle run command: 409 conflict: Box is not running')
  const wrong = await cubicle('cbk_wrong', { base: fake.base }).get(box.id).catch((error: Error) => error)
  expect(String(wrong)).toContain('401 unauthenticated')
  expect(String(refused) + String(wrong)).not.toContain(KEY)
  await c.remove(box.id)
  expect(await c.get(box.id)).toBeNull()
})

it('keeps its hands off: a guarded client refuses a Box without its label and a snapshot that isn’t its template', async () => {
  const trial = await fake.addBox({ name: 'superego-trial' })
  const foreign = await fake.addSnapshot('someone-elses')
  const g = guarded(client(), 'me', () => false)
  await expect(g.pause(trial.id)).rejects.toThrow("superego-trial isn't a Box this machine's cloud-machines made")
  await expect(g.exec(trial.id, ['true'])).rejects.toThrow(/isn't a Box/)
  await expect(g.remove(trial.id)).rejects.toThrow(/isn't a Box/)
  await expect(g.snapshotRemove(foreign)).rejects.toThrow(/isn't one of cloud-machines' templates/)
  await expect(g.create({ name: 'x', size: 'small', labels: {}, idleSeconds: 60, key: 'k' })).rejects.toThrow(/made with its label/)
  expect(fake.boxes.get(trial.id)?.state).toBe('running')
  expect(fake.snapshots.has(foreign)).toBe(true)
  expect(fake.seen.filter((s) => s.method !== 'GET')).toEqual([])
})

it('makes room for a template by deleting only its own: the family’s older one first, then old base templates; else says why', async () => {
  const c = client()
  const t = (snapshot: string, kind: Template['kind'], superego: string, createdAt: number, project?: string): Template =>
    ({ snapshot, kind, superego, size: 'small', createdAt, ...(project ? { project } : {}) })
  const f1 = await fake.addSnapshot('theirs-1')
  const f2 = await fake.addSnapshot('theirs-2')
  const base = await fake.addSnapshot('sgcm-base-aaaaaaa')
  // Full, and nothing of its own to replace: not saved, nobody's deleted.
  const full = await makeRoom(c, [t(base, 'base', 'aaa', 1)], { kind: 'project', project: 'p', superego: 'aaa' })
  expect(full).toMatchObject({ room: false, why: '3 snapshots are saved already, none of them one this would replace' })
  expect([...fake.snapshots.keys()].sort()).toEqual([f1, f2, base].sort())
  // The project's old one is replaced.
  await c.snapshotRemove(f2)
  const old = await fake.addSnapshot('sgcm-p-old')
  const replaced = await makeRoom(c, [t(base, 'base', 'aaa', 1), t(old, 'project', 'aaa', 2, 'p')], { kind: 'project', project: 'p', superego: 'aaa' })
  expect(replaced.room).toBe(true)
  expect(replaced.templates.map((x) => x.snapshot)).toEqual([base])
  expect(fake.snapshots.has(f1) && fake.snapshots.has(base) && !fake.snapshots.has(old)).toBe(true)
  // Another project's template stays; a base of an older Superego goes first.
  const other = await fake.addSnapshot('sgcm-q')
  const roomed = await makeRoom(c, [t(base, 'base', 'old', 1), t(other, 'project', 'aaa', 2, 'q')], { kind: 'project', project: 'p', superego: 'aaa' })
  expect(roomed.room).toBe(true)
  expect(fake.snapshots.has(other) && fake.snapshots.has(f1) && !fake.snapshots.has(base)).toBe(true)
})

it('picks this project’s template at this Superego, then the base, then older ones; never one bigger than the Box', () => {
  const t = (snapshot: string, kind: Template['kind'], superego: string, size = 'small', project?: string): Template =>
    ({ snapshot, kind, superego, size, createdAt: 1, ...(project ? { project } : {}) })
  const all = [t('base-old', 'base', 'old'), t('base', 'base', 'new'), t('p-old', 'project', 'old', 'small', 'p'), t('p', 'project', 'new', 'default', 'p')]
  expect(pick(all, { project: 'p', superego: 'new', size: 'default' })?.snapshot).toBe('p')
  expect(pick(all, { project: 'p', superego: 'new', size: 'small' })?.snapshot).toBe('base')
  expect(pick(all, { project: 'q', superego: 'new', size: 'small' })?.snapshot).toBe('base')
  expect(pick(all, { superego: 'newer', size: 'small', project: 'p' })?.snapshot).toBe('p-old')
  expect(pick([], { superego: 'x', size: 'small' })).toBeUndefined()
})
