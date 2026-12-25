// What's the user's own on a VM: the files they chose copied there, and in no template; the environment their project's
// VMs get, asked once; the models there'll be, known before there is one; and a kept machine's deletion put off, or said.
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { defineDaemonExtension } from 'superego'
import { testDaemon } from 'superego/testing'
import { gather } from './copies.ts'
import { cloudMachinesExtension } from './daemon.ts'
import { modelsOf, withReport, type Reported } from './models.ts'
import { about, ACTIONS, COPIES, KEY, OLD_PROJECT_SETTING, PROJECT, type CopyRow } from './shared.ts'
import { API_KEY, fakeJob, git, idle, repo, sh, working, world } from './test-world.ts'

const DAY = 24 * 3600_000
const put = async (path: string, text: string) => { await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, text) }
const has = (path: string) => stat(path).then(() => true, () => false)

it('copies nothing until it’s turned on; then the files chosen, no link followed out and no credential, to the VM and into no template', async () => {
  const w = await world()
  await w.daemon.until(() => Boolean(w.machines.state.owner), 'owned')
  // The test daemon's own ~/.agents.
  const sections = async () => (await w.daemon.call<{ value: { sections: { id: string; data?: { rows: CopyRow[] } }[] } }>('settings.watch')).value.sections.find((s) => s.id === COPIES)!.data!.rows
  const agents = (await sections())[1]!.detail.replace(/^No |^\d+ in /, '').replace(/^~/, process.env.HOME!).replace(/;.*$/, '').replace(/\/skills$/, '')
  expect((await sections()).map((r) => [r.on, r.missing ?? false])).toEqual([[false, true], [false, true], [false, true], [false, true]])
  const outside = await mkdtemp(join(tmpdir(), 'cm-outside-'))
  await put(join(outside, 'private.md'), 'not chosen')
  await put(join(agents, 'AGENTS.md'), 'be kind')
  await put(join(agents, 'AGENTS.local.md'), 'only on this computer')
  await put(join(agents, 'skills', 'commit', 'SKILL.md'), 'commit well')
  await put(join(agents, 'skills', 'commit', '.env'), 'TOKEN=1')
  await put(join(agents, 'skills', 'commit', 'notes.txt'), 'ghp_0123456789abcdefghijABCDEFGHIJ012345')
  await put(join(agents, 'skills', 'commit', 'node_modules', 'x', 'index.js'), 'x')
  await symlink(outside, join(agents, 'skills', 'linked'))
  await symlink(join(outside, 'private.md'), join(agents, 'skills', 'commit', 'private.md'))
  try {
    const first = await w.start('o1')
    await w.engine().prepare('cubicle', first, { size: 'small', environment: 'app', saveTemplate: true }, fakeJob(first.id).job)
    const box = [...w.fake.boxes.values()][0]!
    // Nothing of the user's: the line on GitHub alone, which every VM's agents get.
    expect((await sh('find', [join(box.home, '.agents'), '-type', 'f'])).stdout.trim()).toBe(join(box.home, '.agents', 'AGENTS.md'))
    expect(await readFile(join(box.home, '.agents', 'AGENTS.md'), 'utf8')).toMatch(/^<!-- superego-cloud: github -->\nGitHub: Superego’s GitHub access is off for this VM .*\n<!-- \/superego-cloud: github -->\n$/)

    await w.daemon.dispatch('settings.set', { key: KEY.copyInstructions, value: true })
    await w.daemon.dispatch('settings.set', { key: KEY.copySkills, value: true })
    expect((await sections()).map((r) => r.on)).toEqual([true, true, false, false])
    expect((await sections())[1]!.detail).toMatch(/^1 in .*\/skills; 1 linked from elsewhere stays here$/)
    // A new Superego: this one's base and project templates are made anew, after which the files are copied.
    await git(w.superegoRepo, 'commit', '-q', '--allow-empty', '-m', 'newer')
    const second = await w.start('o2')
    await w.engine().prepare('cubicle', second, { size: 'small', environment: 'app', saveTemplate: true }, fakeJob(second.id).job)
    const home = [...w.fake.boxes.values()][1]!.home
    expect(await readFile(join(home, '.agents', 'AGENTS.md'), 'utf8')).toMatch(/^be kind\n\n<!-- superego-cloud: github -->/)
    expect((await sh('find', [join(home, '.agents'), '-type', 'f', '-o', '-type', 'l'])).stdout.trim().split('\n').map((f) => f.slice(home.length + 1)).sort()).toEqual(['.agents/AGENTS.md', '.agents/skills/commit/SKILL.md'])
    expect(await has(join(home, '.superego-cloud', 'copies.tgz'))).toBe(false)
    const rec = w.engine().kept().machines[1]!
    expect(rec.steps.find((s) => s.step === 'copies')!.note).toBe('2 files; 4 left here, its log says which')
    for (const s of w.fake.snapshots.values()) expect(await has(join(s.dir, '.agents')), s.name).toBe(false)
    // A third, from the template saved by the second, with them turned off again: none of it.
    await w.daemon.dispatch('settings.set', { key: KEY.copyInstructions, value: false })
    await w.daemon.dispatch('settings.set', { key: KEY.copySkills, value: false })
    const third = await w.start('o3')
    await w.engine().prepare('cubicle', third, { size: 'small', environment: 'app' }, fakeJob(third.id).job)
    const its = join([...w.fake.boxes.values()][2]!.home, '.agents')
    expect(await has(join(its, 'skills'))).toBe(false)
    expect(await readFile(join(its, 'AGENTS.md'), 'utf8')).not.toContain('be kind')
  } finally { for (const x of ['AGENTS.md', 'AGENTS.local.md', 'skills']) await rm(join(agents, x), { recursive: true, force: true }) }
}, 60_000)

it('leaves out what looks like a credential by its name or by what’s in it, not a page or an example about one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cm-gather-'))
  for (const [name, text] of Object.entries({
    'SKILL.md': 'x', 'secrets.md': 'how to keep them', '.env.example': 'KEY=', 'run.sh': 'x', '.env.local': 'x', 'id_ed25519': 'x', 'server.pem': 'x', 'credentials.json': 'x', '.netrc': 'x', 'token.json': 'x',
    'odd.txt': '-----BEGIN OPENSSH PRIVATE KEY-----', 'curl.sh': `curl -H \"${'sk-ant-'}${'a1'.repeat(20)}\"`,
  })) await put(join(dir, name), text)
  const { files, credentials } = await gather([{ id: 'skills', from: dir, to: 'there' }])
  expect(files.map((f) => f.to)).toEqual(['there/.env.example', 'there/SKILL.md', 'there/run.sh', 'there/secrets.md'])
  expect(credentials).toHaveLength(8)
}, 20_000)

const TWO = { farm: { OPENROUTER_API_KEY: 'x' }, work: { ANTHROPIC_API_KEY: 'x' } }
const envOf = async (w: Awaited<ReturnType<typeof world>>, project = w.project.id) => {
  const { models } = await w.handle.place!.describe({ cwd: w.app, project })
  return models && 'env' in models ? [models.env, models.about] : models
}

it('asks which environment a project’s VMs get, once, before anything’s made; remembered for it, None too', async () => {
  const w = await world({ environments: TWO })
  await w.daemon.until(() => Boolean(w.handle.place), 'the place')
  // None used yet: told of the one the question offers first.
  expect(await envOf(w)).toEqual([['OPENROUTER_API_KEY'], 'Key from the farm environment'])
  const start = await w.start('e1')
  // The run ends at the question, as the core has it.
  const asked = fakeJob(start.id, { environment: () => { throw new Error('suspended') } })
  await expect(w.handle.place!.prepare(start, asked.job)).rejects.toThrow('suspended')
  expect(asked.said.asked[0]).toMatchObject({ title: 'Which environment do Acme App’s VMs get?', choices: [{ id: 'env:farm', label: 'farm' }, { id: 'env:work', label: 'work' }, { id: 'none', label: 'None' }] })
  expect(w.fake.boxes.size).toBe(0)
  await w.handle.place!.prepare(start, fakeJob(start.id, { environment: 'env:work' }).job)
  expect([...w.fake.boxes.values()][0]!.environment).toBe('work')
  const second = await w.start('e2')
  const quiet = fakeJob(second.id)
  await w.handle.place!.prepare(second, quiet.job)
  expect(quiet.said.asked).toEqual([])

  // Another project's first: the last one used is what it's told of, and offered first; after a restart too.
  await w.daemon.restart()
  await w.daemon.until(() => Boolean(w.handle.engine?.started()) && w.machines.state.owned === 2, 'back')
  const other = await w.daemon.dispatch<{ id: string }>('project.create', { path: await repo({ 'a.txt': 'a' }), name: 'Other' })
  expect(await envOf(w, other.id)).toEqual([['ANTHROPIC_API_KEY'], 'Key from the work environment'])
  const its = { ...await w.start('e3'), project: other.id }
  const again = fakeJob(its.id, { environment: 'none' })
  await w.handle.place!.prepare(its, again.job)
  expect(again.said.asked[0]!.choices.map((c) => c.label)).toEqual(['work', 'farm', 'None'])
  expect([...w.fake.boxes.values()][2]!.environment).toBeNull()
  // None is an answer: it isn't asked again, nor told of another's.
  expect(await envOf(w, other.id)).toBeUndefined()
}, 60_000)

it('uses the only environment there is without asking, and tells of its models before the first VM; with none, nothing', async () => {
  const w = await world({ environments: { farm: TWO.farm } })
  await w.daemon.until(() => Boolean(w.handle.place), 'the place')
  expect(await envOf(w)).toEqual([['OPENROUTER_API_KEY'], 'Key from the farm environment'])
  const start = await w.start('o1')
  const quiet = fakeJob(start.id)
  await w.handle.place!.prepare(start, quiet.job)
  expect(quiet.said.asked).toEqual([])
  expect([...w.fake.boxes.values()][0]!.environment).toBe('farm')
  const none = await world({ environments: {} })
  await none.daemon.until(() => Boolean(none.handle.place), 'the place')
  expect(await envOf(none)).toBeUndefined()
}, 40_000)

const model = (value: string, group: string) => ({ value, label: value, group, thinking: [] })
const report = (more: Partial<Reported>): Reported => ({ provider: 'cubicle', environment: 'app', superego: 'aaa', keys: ['OPENROUTER_API_KEY'], at: 1, catalog: { models: [model('openrouter/opus', 'OpenRouter')], default: { model: 'openrouter/opus', thinking: 'medium' } }, ...more })

it('knows a new one’s models from the last like it, else gives what its keys are called for Superego to say', () => {
  const want = { provider: 'cubicle', environment: 'app', superego: 'aaa', keys: ['OPENROUTER_API_KEY'] }
  const about = 'Key from the app environment'
  expect(modelsOf([report({})], want)).toEqual({ from: 'machine', catalog: report({}).catalog, about: { OpenRouter: about } })
  // Another Superego, its keys changed since, or none like it yet.
  expect(modelsOf([report({})], { ...want, superego: 'bbb' })).toEqual({ env: ['OPENROUTER_API_KEY'], about })
  expect(modelsOf([report({})], { ...want, keys: ['ANTHROPIC_API_KEY'] })).toEqual({ env: ['ANTHROPIC_API_KEY'], about })
  // No environment, or one whose names can't be read.
  expect(modelsOf([report({})], { ...want, environment: null, keys: [] })).toBeUndefined()
  expect(modelsOf([], { ...want, keys: null })).toBeUndefined()
  expect(withReport([report({ at: 1 }), report({ environment: 'other' })], report({ at: 2 })).map((r) => r.at)).toEqual([2, 1])
})

it('keeps what a new one reported, for the next of its environment', async () => {
  const w = await world({ environments: { app: { OPENROUTER_API_KEY: 'sk-never-read' } } })
  await w.daemon.until(() => Boolean(w.handle.place), 'the place')
  await w.daemon.dispatch('project.update', { id: w.project.id, settings: { [PROJECT.environment]: 'app' } })
  const place = w.handle.place!
  expect(await place.describe({ cwd: w.app, project: w.project.id })).toEqual({ note: 'main as it is on this computer', models: { env: ['OPENROUTER_API_KEY'], about: 'Key from the app environment' } })
  // Superego makes the menu of it.
  const known = await w.daemon.dispatch<{ models?: { from: string; catalog: { models: { value: string }[] } } }>('place.describe', { place: 'cloud-machines.cubicle', cwd: w.app, project: w.project.id })
  expect(known.models).toMatchObject({ from: 'keys' })
  expect(known.models!.catalog.models.every((m) => m.value.startsWith('openrouter/'))).toBe(true)
  w.machines.answers['agent.models'] = () => ({ models: [model('openrouter/opus', 'OpenRouter')], default: { thinking: null } })
  const start = await w.start('m1')
  const { machine } = await place.prepare(start, fakeJob(start.id).job)
  w.machines.show(machine, [])
  let described: Awaited<ReturnType<typeof place.describe>> = {}
  await w.daemon.until(async () => 'catalog' in ((described = await place.describe({ cwd: w.app, project: w.project.id })).models ?? {}), 'known')
  expect(described.models).toMatchObject({ from: 'machine', catalog: { models: [{ value: 'openrouter/opus' }] }, about: { OpenRouter: 'Key from the app environment' } })
  // Signed in there by hand since, it's no longer what a new one has.
  w.machines.answers['agent.models'] = () => ({ models: [model('openrouter/opus', 'OpenRouter'), model('openai/gpt', 'OpenAI')], default: { thinking: null } })
  await w.machines.core.wake(machine)
  await new Promise((r) => setTimeout(r, 200))
  expect((await place.describe({ cwd: w.app, project: w.project.id })).models).toMatchObject({ catalog: { models: [{ value: 'openrouter/opus' }] } })
  expect(described.models).toEqual((await place.describe({ cwd: w.app, project: w.project.id })).models)
}, 30_000)

it('puts off a kept machine’s deletion two days before, and says so when it can’t; a thread’s is only warned of', async () => {
  const w = await world()
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  const box = w.box(id)
  w.machines.show(m.link!, [idle('t1')])
  await w.daemon.dispatch(ACTIONS.sleep, { id })
  await w.until(id, (x) => x.shown === 'asleep', 'asleep')
  const refreshes = () => w.machines.calls.filter((c) => c.method === 'refresh').length
  box.expiresAt = new Date(Date.now() + 3 * DAY).toISOString()
  await new Promise((r) => setTimeout(r, 300))
  expect(refreshes()).toBe(0)
  // No room for it at Cubicle: said, and tried again.
  w.fake.fault({ route: 'start', status: 503, code: 'capacity' })
  box.expiresAt = new Date(Date.now() + 1.5 * DAY).toISOString()
  await w.until(id, (x) => x.warnings.some((s) => s.includes("Couldn't be started to put its deletion off: Cubicle has no room")), 'said')
  await w.until(id, (x) => !x.warnings.some((s) => s.includes('put its deletion off')) && (x.expiresAt ?? 0) > Date.now() + 13 * DAY, 'put off')
  expect(refreshes()).toBe(2)
  expect(box.state).toBe('paused')
  // A start that waits (for a model, say) is said, though there's no work there to lose; and nothing starts it.
  const start = await w.start('x1')
  const { machine } = await w.engine().prepare('cubicle', start, { size: 'small', environment: null }, fakeJob(start.id).job)
  const waiting = [...w.fake.boxes.values()].find((b) => b.id !== box.id)!
  waiting.state = 'paused'
  await w.machines.core.look(machine)
  waiting.expiresAt = new Date(Date.now() + 2 * DAY).toISOString()
  await w.until(w.engine().kept().machines[1]!.id, (x) => x.warnings.join().includes('Fix the dates is deleted in 2 days unless it\'s woken: its thread hasn’t started yet'), 'warned')
  expect(refreshes()).toBe(2)
}, 40_000)

it('updates a kept machine’s Superego while nothing works there, saying why when it can’t', async () => {
  let code = 1
  const ran: string[] = []
  const w = await world({ scripts: { 'update-superego.sh': async (box, _args, say) => { ran.push((await git(join(box.home, '.superego-cloud', 'superego'), 'rev-parse', 'main')).stdout.trim()); say('a secret\n'); return code } } })
  const { id } = await w.create()
  const m = await w.until(id, (x) => x.shown === 'awake', 'awake')
  expect(await w.daemon.dispatch(ACTIONS.update, { id })).toMatchObject({ current: true })
  await git(w.superegoRepo, 'commit', '-q', '--allow-empty', '-m', 'newer')
  const newer = (await git(w.superegoRepo, 'rev-parse', 'HEAD')).stdout.trim()
  w.machines.show(m.link!, [working('t1')])
  await expect(w.daemon.dispatch(ACTIONS.update, { id })).rejects.toThrow(/Not now: a thread there is working/)
  w.machines.show(m.link!, [idle('t1')])
  await w.daemon.dispatch(ACTIONS.update, { id })
  await w.until(id, (x) => x.shown === 'awake' && x.warnings.includes('Superego wasn\'t updated: exited 1; its log says why'), 'said')
  code = 0
  await w.daemon.dispatch(ACTIONS.update, { id })
  await w.until(id, (x) => x.shown === 'awake' && !x.warnings.some((s) => s.includes('updated')), 'updated')
  expect(ran).toEqual([newer, newer])
  expect(w.rec(id).superego).toBe(newer)
}, 40_000)

it('takes over the key and the projects’ choices from where they were before', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'cm-old-'))
  const app = await repo({ 'a.txt': 'a' })
  // As 0.1 left them.
  const before = await testDaemon({ dataDir, extensions: [defineDaemonExtension({
    ...about, settings: [{ id: about.name, title: 'x', settings: [{ key: KEY.apiKey, title: 'Cubicle API key', type: { type: 'secret' } }] }],
    setup(superego) { superego.projectSetting({ key: OLD_PROJECT_SETTING, title: 'x', schema: { type: 'object' } as never }) },
  })] })
  await before.setSecret(KEY.apiKey, API_KEY)
  const project = await before.dispatch<{ id: string }>('project.create', { path: app, name: 'App' })
  await before.dispatch('project.update', { id: project.id, settings: { [OLD_PROJECT_SETTING]: { environment: 'app', saveTemplate: true } } })
  await before.close()
  let used = ''
  const after = await testDaemon({ dataDir, extensions: [cloudMachinesExtension({ provider: (key) => { used = key; throw new Error('not reached') } })] })
  try {
    await after.until(() => used === API_KEY, 'the key found')
    const settings = async () => (await after.dispatch<{ id: string; settings: Record<string, unknown> }[]>('project.list')).find((p) => p.id === project.id)!.settings
    await after.until(async () => OLD_PROJECT_SETTING in await settings() === false, 'moved')
    expect(await settings()).toMatchObject({ [PROJECT.environment]: 'app', [PROJECT.template]: true })
    await after.until(async () => JSON.stringify(JSON.parse(await readFile(join(dataDir, 'secrets.json'), 'utf8'))).includes(KEY.cubicle), 'under its own name')
    expect(await readFile(join(dataDir, 'secrets.json'), 'utf8')).not.toContain(`"${KEY.apiKey}"`)
  } finally { await after.close(); await rm(dataDir, { recursive: true, force: true }) }
}, 30_000)
