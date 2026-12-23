// The Cubicle client against the stand-in for its API, and templates' eviction: what's sent (labels, the
// Idempotency-Key, the key only as a bearer token), what's refused, and which snapshots may go when the account's three
// are taken: this extension's own, oldest of the family first; never another's.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { cubicle } from './cubicle.ts'
import { guarded } from './engine.ts'
import { fakeCubicle, type FakeCubicle } from './fake-cubicle.ts'
import { ProviderError } from './provider.ts'
import { LABEL } from './shared.ts'
import { makeRoom, pick, type Template } from './templates.ts'

const KEY = 'cbk_test_never_said'
let fake: FakeCubicle
beforeEach(async () => { fake = await fakeCubicle({ key: KEY, environments: { app: { A: '1', MODEL_API_KEY: 'sk-never-read' } }, plainVariables: ['A'] }) })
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
  // What its variables are called, never what they hold: not even one Cubicle gives the value of.
  expect(await c.environments()).toEqual([{ name: 'app', variables: ['A', 'MODEL_API_KEY'] }])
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
    ({ snapshot, provider: 'cubicle', kind, superego, size: 'small', createdAt, ...(project ? { project } : {}) })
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
    ({ snapshot, provider: 'cubicle', kind, superego, size, createdAt: 1, ...(project ? { project } : {}) })
  const all = [t('base-old', 'base', 'old'), t('base', 'base', 'new'), t('p-old', 'project', 'old', 'small', 'p'), t('p', 'project', 'new', 'default', 'p')]
  expect(pick(all, { project: 'p', superego: 'new', size: 'default' })?.snapshot).toBe('p')
  expect(pick(all, { project: 'p', superego: 'new', size: 'small' })?.snapshot).toBe('base')
  expect(pick(all, { project: 'q', superego: 'new', size: 'small' })?.snapshot).toBe('base')
  expect(pick(all, { superego: 'newer', size: 'small', project: 'p' })?.snapshot).toBe('p-old')
  expect(pick([], { superego: 'x', size: 'small' })).toBeUndefined()
})

it('answers a Box still starting at once, its id to keep, and waits for it apart; a failed one says why', async () => {
  const slow = await fakeCubicle({ key: KEY, createMs: 200, waitMs: 10 })
  try {
    const c = cubicle(KEY, { base: slow.base, pollMs: 10, homeOf: slow.homeOf })
    const made = await c.create({ name: 'slow', size: 'small', labels: {}, idleSeconds: 60, key: 's-1' })
    expect(made.state).toBe('starting')
    expect((await c.running(made.id)).state).toBe('running')
    slow.failNextCreate('no disk')
    const broken = await c.create({ name: 'broken', size: 'small', labels: {}, idleSeconds: 60, key: 's-2' })
    await expect(c.running(broken.id)).rejects.toThrow('Cubicle start Box: the Box failed: no disk')
    // The same key with another body: Cubicle's 409, not a second Box.
    await expect(c.create({ name: 'slow', size: 'small', labels: {}, idleSeconds: 120, key: 's-1' })).rejects.toThrow('409 conflict')
    expect(slow.boxes.size).toBe(2)
  } finally { await slow.close() }
})

it('lists environments without a page size the route doesn’t take, says the gateway’s key, and never follows a redirect', async () => {
  const c = client()
  await c.environments()
  expect(fake.seen.find((s) => s.path.includes('/environments'))?.path).toBe('/v1/orgs/acme/environments')
  expect(await c.hostKey()).toEqual({ host: 'ssh.cubicle.test', publicKey: expect.stringMatching(/^ssh-ed25519 /) })
  const { createServer } = await import('node:http')
  const elsewhere: string[] = []
  const away = createServer((req, res) => { elsewhere.push(String(req.headers.authorization)); res.end('{}') })
  const redirecting = createServer((_req, res) => { res.writeHead(307, { location: `http://127.0.0.1:${(away.address() as { port: number }).port}/v1/me` }); res.end() })
  await new Promise<void>((r) => away.listen(0, '127.0.0.1', r))
  await new Promise<void>((r) => redirecting.listen(0, '127.0.0.1', r))
  try {
    const r = cubicle(KEY, { base: `http://127.0.0.1:${(redirecting.address() as { port: number }).port}` })
    await expect(r.limits()).rejects.toThrow(/refused a redirect/)
    expect(elsewhere).toEqual([])
  } finally {
    away.close()
    redirecting.close()
  }
})

it('says when what it asked for may have been done all the same, and finds the Box of a create whose answer was lost by asking again', async () => {
  const c = client()
  const box = { name: 'lost', size: 'small', labels: { [LABEL]: 'me' }, idleSeconds: 300, key: 'k-lost' }
  fake.lose('create', 80)
  const error = await c.create(box).catch((e: unknown) => e) as ProviderError
  expect(error).toBeInstanceOf(ProviderError)
  expect(error).toMatchObject({ unsettled: true, code: 'no_answer' })
  // Not there yet, so a look at the list settles nothing; the same create again does.
  expect(await c.list({ [LABEL]: 'me' })).toEqual([])
  const made = await c.create(box)
  expect((await c.list({ [LABEL]: 'me' })).map((b) => b.id)).toEqual([made.id])
  expect(fake.boxes.size).toBe(1)
  // A lost pause and a lost delete were done; asked again, each is as it was.
  fake.lose('pause')
  await expect(c.pause(made.id)).rejects.toMatchObject({ unsettled: true })
  expect((await c.pause(made.id)).state).toBe('asleep')
  fake.lose('delete')
  await expect(c.remove(made.id)).rejects.toMatchObject({ unsettled: true })
  await c.remove(made.id)
  expect(await c.get(made.id)).toBeNull()
  // Its key makes no second one after.
  expect((await c.create(box)).state).toBe('deleting')
  expect(fake.boxes.size).toBe(0)
  // Refused is settled.
  fake.fault({ route: 'create', status: 503, code: 'capacity' })
  await expect(c.create({ ...box, name: 'no-room', key: 'k-room' })).rejects.toMatchObject({ unsettled: false, code: 'capacity' })
})

it('gives up on a call that is never answered, as unsettled', async () => {
  const { createServer } = await import('node:http')
  const silent = createServer(() => {})
  await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r))
  try {
    const c = cubicle(KEY, { base: `http://127.0.0.1:${(silent.address() as { port: number }).port}`, answerMs: 100 })
    await expect(c.get('x')).rejects.toMatchObject({ unsettled: true })
  } finally { silent.closeAllConnections(); silent.close() }
})

it('a short start and pause put off the day a paused Box is deleted; a pause of one that is paused doesn’t', async () => {
  const c = client()
  const { id } = await c.create({ name: 'rest', size: 'small', labels: {}, idleSeconds: 60, key: 'k-rest' })
  await c.pause(id)
  const first = (await c.get(id))!.expiresAt!
  await new Promise((r) => setTimeout(r, 30))
  await c.pause(id)
  expect((await c.get(id))!.expiresAt).toBe(first)
  expect((await c.start(id)).expiresAt).toBeNull()
  expect((await c.pause(id)).expiresAt!).toBeGreaterThan(first)
})
