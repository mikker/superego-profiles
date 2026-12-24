// cloud-machines against a real daemon, a stand-in for Cubicle's API (fake-cubicle.ts, whose Boxes are folders here
// and whose commands run for real in them, but for installing packages and Superego) and a stand-in for the machines
// list (test-world.ts). Creation step by step, setup and its failure, templates, retry and delete, sleep and wake,
// finished lanes, daemon restarts, and where the key goes.
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { testThread } from 'superego/testing'
import { ACTIONS, LABEL, NOTES, type MachineNote } from './shared.ts'
import { API_KEY, everythingSaid, flags, git, idle, MASTER_KEY, SETUP, sh, working, world } from './test-world.ts'

it('makes a machine for a project: a labelled Box, Superego and the checkout pushed, setup run with the environment, the project joined; the key nowhere else', async () => {
  const said = vi.spyOn(console, 'error')
  const logged = vi.spyOn(console, 'log')
  const w = await world()
  const { id, name } = await w.create()
  const m = await w.until(id, (m) => m.shown === 'awake', 'awake')
  expect(name).toMatch(/^acme-app-/)
  expect(m.steps.map((s) => `${s.step}:${s.state}`)).toEqual([
    'box:done', 'claim:done', 'tools:done', 'superego:done', 'base-template:done', 'checkout:done', 'setup:done',
    'project-template:skipped', 'copies:done', 'daemon:done', 'resume:done', 'add:done', 'discard:skipped',
  ])
  expect(m.setup).toMatchObject({ state: 'ok', code: 0 })
  expect(m.warnings).toEqual([])

  const box = [...w.fake.boxes.values()][0]!
  expect(box.labels[LABEL]).toBe((await w.daemon.call<{ id: string }>('machine.info').catch(() => null))?.id ?? box.labels[LABEL])
  expect(box.labels).toMatchObject({ 'superego-cloud-machine': id })
  expect(box.environment).toBe('app')
  expect(box.pauseOnIdleSeconds).toBe(300)
  // Superego and the project, pushed over git; the project's setup ran with the environment's variables.
  expect(await readFile(join(box.home, 'superego.installed'), 'utf8')).toBe((await git(w.superegoRepo, 'rev-parse', 'HEAD')).stdout)
  expect(await readFile(join(box.home, 'dev', 'acme-app', 'README.md'), 'utf8')).toBe('# app')
  expect(await readFile(join(box.home, 'dev', 'acme-app', 'config', 'master.key'), 'utf8')).toBe(`${MASTER_KEY}\n`)
  expect(await readFile(join(box.home, '.gitconfig'), 'utf8')).toContain('m@example.com')
  // A machine: added by its ssh address, joined to the project at the checkout's folder there.
  expect([...w.machines.links.values()]).toEqual([{ target: `${box.id}@ssh.cubicle.test`, label: name, owner: 'cloud-machines', kind: { icon: 'cloud', detail: 'Cubicle', noun: 'VM' }, state: 'connected' }])
  expect(JSON.parse(await readFile(join(box.home, 'joined.json'), 'utf8'))).toMatchObject({ project: { id: w.project.id }, path: join(box.home, 'dev', 'acme-app') })
  // The base template: saved from a clean Box before it became a machine; no project template (not chosen).
  expect([...w.fake.snapshots.values()].map((s) => s.name)).toEqual([expect.stringMatching(/^sgcm-base-[0-9a-f]{7}$/)])
  expect(w.overview.value.templates).toEqual([expect.objectContaining({ kind: 'base', size: 'small' })])
  // The setup log, kept here.
  const log = await w.daemon.call<{ text: string }>('cloud-machines.log', { id, kind: 'setup' })
  expect(log.text).toContain('Writing the injected Rails master key')
  expect(log.text).toContain('cloud=1')
  // The Box's own runner on Linux; its portable stand-in where that can't run (a Mac).
  expect(log.text).toContain(w.fake.standIns ? 'in a session of its own (stand-in)' : 'cloud-machines: running .agents/setup in a')
  // The key: only ever the Authorization header.
  expect(w.fake.seen.every((s) => s.auth === `Bearer ${API_KEY}`)).toBe(true)
  const everything = await everythingSaid(w)
  expect(everything).not.toContain(API_KEY)
  expect([...said.mock.calls, ...logged.mock.calls].flat().join('\n')).not.toContain(API_KEY)
  for (const b of w.fake.boxes.values()) expect(await sh('grep', ['-rl', API_KEY, b.home]).then(() => 'found', () => 'none')).toBe('none')
}, 30_000)

it('starts the next machine from the base template, and with templates chosen saves the project’s, which the one after starts from', async () => {
  const w = await world()
  const first = await w.create()
  await w.until(first.id, (m) => m.shown === 'awake', 'first awake')
  const second = await w.create({ saveTemplate: true })
  const m2 = await w.until(second.id, (m) => m.shown === 'awake', 'second awake')
  expect(m2.steps.find((s) => s.step === 'box')?.note).toBe('from the base template')
  expect(m2.steps.filter((s) => s.state === 'skipped').map((s) => s.step)).toEqual(['tools', 'superego', 'base-template', 'discard'])
  expect(m2.steps.find((s) => s.step === 'project-template')).toMatchObject({ state: 'done', note: 'saved' })
  // Chosen once, remembered for the project.
  const options = await w.daemon.call<{ projects: { id: string; saveTemplate?: boolean; environment?: string }[] }>('cloud-machines.options')
  expect(options.projects.find((p) => p.id === w.project.id)).toMatchObject({ saveTemplate: true, environment: 'app' })
  const snaps = [...w.fake.snapshots.values()]
  expect(snaps.map((s) => s.name).sort()).toEqual([expect.stringMatching(/^sgcm-acme-app-/), expect.stringMatching(/^sgcm-base-/)])
  // The template has no machine's data and no setup log; the secret setup wrote is in it, as the user was told.
  const project = snaps.find((s) => s.name.startsWith('sgcm-acme-app'))!
  await expect(readdir(join(project.dir, '.superego'))).rejects.toThrow()
  await expect(readdir(join(project.dir, '.superego-cloud', 'logs'))).rejects.toThrow()
  expect(await readFile(join(project.dir, 'dev', 'acme-app', 'config', 'master.key'), 'utf8')).toBe(`${MASTER_KEY}\n`)

  const third = await w.create()
  const m3 = await w.until(third.id, (m) => m.shown === 'awake', 'third awake')
  expect(m3.steps.find((s) => s.step === 'box')?.note).toBe('from the project template')
  expect(m3.steps.find((s) => s.step === 'setup')).toMatchObject({ state: 'skipped', note: 'the template is current' })
  // A new commit to .agents/setup: the template is no longer current, and setup runs on top of it.
  await writeFile(join(w.app, '.agents', 'setup'), `${SETUP}echo changed\n`)
  await git(w.app, 'commit', '-qam', 'setup changed')
  const fourth = await w.create()
  const m4 = await w.until(fourth.id, (m) => m.shown === 'awake', 'fourth awake')
  expect(m4.steps.find((s) => s.step === 'setup')).toMatchObject({ state: 'done' })
}, 60_000)

it('leaves a machine whose setup failed usable, says so with the log and Run again, and never saves it as a template', async () => {
  const w = await world()
  await writeFile(join(w.app, '.agents', 'setup'), '#!/usr/bin/env bash\necho "ERROR: The Rails master key is required" >&2\nexit 1\n')
  await git(w.app, 'commit', '-qam', 'needs a key')
  const { id } = await w.create({ saveTemplate: true, environment: undefined })
  const m = await w.until(id, (m) => m.shown === 'setup failed', 'setup failed')
  expect(m.warnings).toContain('.agents/setup exited 1')
  // And for its thread: what a window reads by the machine's owner and its id.
  const notes = await w.daemon.watch<Record<string, MachineNote[]>>(NOTES)
  const note = notes.value[m.link!]![0]!
  expect(note).toMatchObject({ id: expect.stringMatching(/^setup:/), title: '.agents/setup exited 1', detail: 'The VM is up without what it was to set up.' })
  expect((await w.daemon.call<{ text: string }>(note.log!.method, note.log!.params)).text).toContain('The Rails master key is required')
  expect(m.steps.find((s) => s.step === 'project-template')).toMatchObject({ state: 'skipped' })
  expect(m.steps.find((s) => s.step === 'daemon')).toMatchObject({ state: 'done' })
  expect([...w.fake.snapshots.values()].map((s) => s.name)).toEqual([expect.stringMatching(/^sgcm-base-/)])
  expect((await w.daemon.call<{ text: string }>('cloud-machines.log', { id, kind: 'setup' })).text).toContain('The Rails master key is required')

  // Fixed, and run again on the machine: ok now, and still no template (a machine's disk never becomes one).
  await writeFile(join(w.app, '.agents', 'setup'), SETUP)
  const box = [...w.fake.boxes.values()][0]!
  await writeFile(join(box.home, 'dev', 'acme-app', '.agents', 'setup'), '#!/usr/bin/env bash\necho fixed\n')
  await w.daemon.dispatch(ACTIONS.setup, { id })
  await w.until(id, (m) => m.shown === 'awake' && m.setup?.state === 'ok', 'set up')
  expect(w.fake.snapshots.size).toBe(1)
  await notes.until((all) => !all[m.link!], 'nothing left to say')
}, 30_000)

it('never runs setup on a machine it didn’t make, and never touches a Box without its label', async () => {
  const w = await world()
  const trial = await w.fake.addBox({ name: 'superego-trial' })
  const someone = await w.fake.addBox({ name: 'someone-else', labels: { [LABEL]: 'another-machine' } })
  // Not one of its machines: a machine of the list, this computer, or nothing.
  for (const id of ['link-1', 'local', trial.id, 'superego-trial']) {
    await expect(w.daemon.dispatch(ACTIONS.setup, { id })).rejects.toThrow(/No cloud machine/)
    await expect(w.daemon.dispatch(ACTIONS.remove, { id })).rejects.toThrow(/No cloud machine/)
  }
  const { id } = await w.create()
  await w.until(id, (m) => m.shown === 'awake', 'awake')
  await w.engine().tick()
  // Its Box loses its label (relabelled elsewhere): from then on it's left alone, setup and delete refused.
  const box = [...w.fake.boxes.values()].find((b) => b.labels['superego-cloud-machine'] === id)!
  const before = w.fake.commandsOf(box.id).length
  box.labels = {}
  await expect(w.daemon.dispatch(ACTIONS.setup, { id })).rejects.toThrow()
  await expect(w.machines.core.delete(w.machine(id)!.link!)).rejects.toThrow(/isn't a Box this machine's cloud-machines made/)
  expect(w.fake.commandsOf(box.id).length).toBe(before)
  expect(w.fake.boxes.has(box.id)).toBe(true)
  // The others: never named in a request.
  const touched = w.fake.seen.filter((s) => s.path.includes(trial.id) || s.path.includes(someone.id) || s.path.includes('superego-trial') || s.path.includes('someone-else'))
  expect(touched).toEqual([])
  expect(w.fake.boxes.get(trial.id)?.state).toBe('running')
  expect(w.fake.boxes.get(someone.id)?.state).toBe('running')
}, 30_000)

it('pauses a Box whose creation failed, then retries from the step that failed, or deletes it all', async () => {
  let failures = 1
  const w = await world({
    scripts: {
      'install-superego.sh': async (box, _args, say) => {
        if (failures-- > 0) { say('pnpm install: ERR_PNPM_FETCH_503\n'); return 1 }
        await writeFile(join(box.home, 'superego.installed'), 'yes')
        return 0
      },
    },
  })
  const { id } = await w.create()
  const failed = await w.until(id, (m) => m.shown === 'failed', 'failed')
  expect(failed.error).toBe('Installing Superego failed: exited 1; its log says why')
  expect(failed.steps.find((s) => s.step === 'superego')).toMatchObject({ state: 'failed' })
  const box = [...w.fake.boxes.values()][0]!
  expect(box.state).toBe('paused')
  expect((await w.daemon.call<{ text: string }>('cloud-machines.log', { id, kind: 'create' })).text).toContain('Installing Superego failed')

  await w.daemon.dispatch(ACTIONS.retry, { id })
  await w.until(id, (m) => m.shown === 'awake', 'awake after retry')
  expect(w.fake.boxes.size).toBe(1)
  expect(w.fake.seen.filter((s) => s.method === 'POST' && s.path === '/v1/boxes')).toHaveLength(1)

  // Another fails, and is deleted: its Box, its link and its record gone.
  w.fake.scripts['claim.sh'] = (_box, _args, say) => { say('no space left on device\n'); return 1 }
  const other = await w.create()
  await w.until(other.id, (m) => m.shown === 'failed', 'second failed')
  await w.daemon.dispatch(ACTIONS.remove, { id: other.id })
  await w.overview.until((o) => !o.machines.some((m) => m.id === other.id), 'gone')
  expect(w.fake.boxes.size).toBe(1)
  // And the one that works, deleted: its machine taken off the list too.
  await expect(w.daemon.dispatch(ACTIONS.remove, { id })).rejects.toThrow(/is deleted by Superego/)
  await w.machines.core.delete(w.machine(id)!.link!)
  await w.overview.until((o) => o.machines.length === 0, 'all gone')
  expect(w.fake.boxes.size).toBe(0)
  expect(w.machines.links.size).toBe(0)
}, 30_000)

it('picks up where it was after a daemon restart in the middle of creation and of setup, running nothing twice', async () => {
  const w = await world()
  const release = w.fake.hold('setup.sh')
  const { id } = await w.create()
  await w.until(id, (m) => m.shown === 'setting up', 'setting up')
  await w.daemon.until(() => [...w.fake.commands.values()].some((c) => c.argv[3] === 'setup.sh'), 'setup started')
  await w.daemon.restart()
  release()
  await w.until(id, (m) => m.shown === 'awake', 'awake after restart', 20_000)
  const box = [...w.fake.boxes.values()][0]!
  expect(w.fake.commandsOf(box.id).filter((c) => c.argv[3] === 'setup.sh')).toHaveLength(1)
  expect((await readFile(join(box.home, 'setup.runs'), 'utf8')).trim().split('\n')).toHaveLength(1)
  expect(w.fake.boxes.size).toBe(1)
  expect((await w.daemon.call<{ text: string }>('cloud-machines.log', { id, kind: 'setup' })).text).toContain('Writing the injected Rails master key')

  // In the middle of making the Box itself: the same Box (its create is idempotent), not a second.
  const releaseBase = w.fake.hold('claim.sh')
  const second = await w.create()
  await w.daemon.until(() => w.fake.boxes.size === 2, 'second Box')
  await w.daemon.restart()
  releaseBase()
  await w.until(second.id, (m) => m.shown === 'awake', 'second awake', 20_000)
  expect(w.fake.boxes.size).toBe(2)
}, 60_000)

