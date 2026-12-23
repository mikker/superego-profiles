// The whole of it against real Cubicle, in a daemon of its own: a machine made for a project (Superego's repo, in a
// scratch clone), its .agents/setup run, templates saved, a second made from them, an agent at work there with a model,
// asleep by itself after, woken, deleted. Skipped unless CUBICLE_LIVE_KEY is set; CM_SUPEREGO names the Superego
// checkout (CM_FROM_SOURCE=1: machines get its main, not the newest release), CM_ENVIRONMENT the Cubicle environment with a model key. It costs a few cents and takes some 15 minutes;
// every Box and template it made is deleted at the end, whatever happened, and what couldn't be is named.
//
//   CUBICLE_LIVE_KEY=cbk_… CM_SUPEREGO=~/dev/superego CM_ENVIRONMENT=superego \
//     superego extension test "$PWD/whole.live.test.ts" --timeout 2400
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { testDaemon, type TestDaemon } from 'superego/testing'
import { cubicle } from './cubicle.ts'
import { cloudMachinesExtension } from './daemon.ts'
import type { Engine } from './engine.ts'
import { ACTIONS, KEY, LABEL, METHODS, VALUE, type MachineView, type Overview } from './shared.ts'

const key = process.env.CUBICLE_LIVE_KEY
const superegoRepo = (process.env.CM_SUPEREGO ?? '~/dev/superego').replace(/^~/, homedir())
const environment = process.env.CM_ENVIRONMENT
const sh = promisify(execFile)
const began = Date.now()
const say = (what: string, answer: unknown = '') => console.log(`live +${Math.round((Date.now() - began) / 1000)}s: ${what}${answer === '' ? '' : `: ${typeof answer === 'string' ? answer : JSON.stringify(answer)}`}`)

describe.skipIf(!key)('a whole cloud machine, live', () => {
  let daemon: TestDaemon | undefined
  let other: TestDaemon | undefined
  let engine: Engine
  let clone: string
  let mine = ''

  // What it made, by its own record and by what Cubicle lists (a run that failed early included), then listed again.
  afterAll(async () => {
    const c = cubicle(key!)
    const kept = engine?.kept()
    const templates = new Set(kept?.templates.map((t) => t.snapshot) ?? [])
    for (const m of kept?.machines ?? []) if (m.boxId) mine ||= (await c.get(m.boxId).catch(() => undefined))?.labels[LABEL] ?? ''
    await daemon?.close().catch((error) => console.error('live: closing the daemon:', error))
    await other?.close().catch((error) => console.error('live: closing the other daemon:', error))
    if (clone) await rm(clone, { recursive: true, force: true })
    const boxes = async () => mine ? await c.list({ [LABEL]: mine }) : []
    for (const box of await boxes()) await c.remove(box.id).catch((error) => console.error(`live: deleting ${box.name}: ${error}`))
    for (const id of templates) await c.snapshotRemove(id).catch((error) => console.error(`live: deleting snapshot ${id}: ${error}`))
    const left = [...(await boxes()).map((b) => `Box ${b.name}`), ...(await c.snapshots()).filter((x) => templates.has(x.id)).map((x) => `snapshot ${x.name}`)]
    if (!mine && kept?.machines.length) left.push('a Box whose label could not be read: look in the dashboard for whole-…')
    if (left.length) throw new Error(`live: STILL THERE, delete by hand: ${left.join('; ')}`)
    say('cleaned up, and nothing of it is listed any more')
  }, 300_000)

  it('makes one, works, sleeps, wakes and goes', async () => {
    clone = await mkdtemp(join(tmpdir(), 'cm-whole-'))
    await sh('git', ['clone', '-q', superegoRepo, clone])
    await sh('git', ['-C', clone, 'remote', 'set-url', 'origin', 'https://github.com/githubnext/superego.git'])
    // A daemon keeps machines at all only once it's given one: another of the test's own.
    other = await testDaemon({})
    // `superego` is the command its links run there: the app's id, a test's own unless named.
    const app = { appId: 'superego' }
    daemon = await testDaemon({ ...app, extensions: [cloudMachinesExtension({ engine: (e) => { engine = e } })], reaches: [{ label: 'other', daemon: other }] })
    const d = daemon
    await d.setSecret(KEY.apiKey, key!)
    // The newest release, as by default; CM_FROM_SOURCE: the checkout's main.
    if (process.env.CM_FROM_SOURCE) await d.dispatch('settings.set', { key: KEY.fromSource, value: true })
    await d.dispatch('settings.set', { key: KEY.superego, value: superegoRepo })
    await d.dispatch('settings.set', { key: KEY.idleMinutes, value: 1 })
    const project = await d.dispatch<{ id: string }>('project.create', { path: clone, name: 'Whole' })
    const overview = await d.watch<Overview>(VALUE)
    let step = ''
    let failed = ''
    const until = async (id: string, check: (m: MachineView) => boolean, what: string, minutes: number) => {
      const o = await overview.until((o) => {
        const m = o?.machines.find((x) => x.id === id)
        if (!m) return false
        const now = JSON.stringify([m.shown, m.error, m.steps?.filter((s) => s.state !== 'done')])
        if (now !== step) say(m.name, step = now)
        if (m.shown === 'failed') { failed = m.id; throw new Error(`failed: ${m.error}`) }
        return check(m)
      }, what, minutes * 60_000).catch(async (error) => {
        // Its log goes with the daemon's folder: what it says, before that.
        for (const kind of failed ? ['create', 'tools', 'superego'] : []) {
          const { text } = await d.call<{ text: string }>(METHODS.log, { id: failed, kind }).catch(() => ({ text: '' }))
          if (text) console.log(`live: ${kind} log, its end:\n${text.slice(-2500)}`)
        }
        throw error
      })
      return o.machines.find((x) => x.id === id)!
    }
    const make = async (saveTemplate: boolean) => {
      const at = Date.now()
      const { id } = await d.dispatch<{ id: string }>(ACTIONS.create, { size: 'small', project: project.id, ...(environment ? { environment } : {}), saveTemplate })
      const made = await until(id, (m) => m.shown === 'awake' || m.shown === 'setup failed', 'awake', 25)
      say(`${made.shown} after ${Math.round((Date.now() - at) / 1000)}s`, made)
      mine ||= (await cubicle(key!).get(engine.kept().machines.find((m) => m.id === id)!.boxId!))!.labels[LABEL]!
      return made
    }
    const rec = (id: string) => engine.kept().machines.find((m) => m.id === id)!

    const first = await make(true)
    expect(first.shown).toBe('awake')
    say('templates', engine.kept().templates)

    const second = await make(true)
    expect(second.shown).toBe('awake')

    // An agent there, with the environment's model key.
    const link = rec(second.id).link!
    const call = <T>(method: string, params: unknown) => d.call<T>('relay.call', { machine: link, method, params })
    if (environment) {
      const [there] = await call<{ paths: string[] }[]>('project.list', {})
      say('the project there', there?.paths)
      const thread = await call<ThreadInfo>('thread.start', { cwd: there!.paths[0], title: 'Live', prompt: 'With separate bash calls, one per turn: run `sleep 50`, three times; then answer with the output of `node --version` and `git status --short | wc -l`.' })
      const at = Date.now()
      await new Promise((r) => setTimeout(r, 150_000))
      say('150s in, with a 1-minute idle timer', { box: (await cubicle(key!).get(rec(second.id).boxId!))?.state, thread: (await call<ThreadInfo[]>('thread.list', {})).find((t) => t.id === thread.id)?.status })
      expect((await cubicle(key!).get(rec(second.id).boxId!))?.state).toBe('running')
      await until(second.id, () => Date.now() - at > 200_000, 'the agent done', 5)
    }
    await until(second.id, (m) => m.shown === 'asleep', 'asleep by itself', 20)
    say('asleep; its Box', (await cubicle(key!).get(rec(second.id).boxId!))?.state)
    await new Promise((r) => setTimeout(r, 120_000))
    const still = (await cubicle(key!).get(rec(second.id).boxId!))?.state
    say('two minutes later', still)
    expect(still).toBe('asleep')

    const at = Date.now()
    await d.dispatch('machine.wake', { id: rec(second.id).link! })
    await until(second.id, (m) => m.shown === 'awake', 'awake again', 5)
    say(`woken in ${Math.round((Date.now() - at) / 1000)}s`)
    for (const m of [second, first]) await d.dispatch(ACTIONS.remove, { id: m.id })
    await overview.until((o) => o?.machines.length === 0, 'both deleted', 120_000)
    expect(await cubicle(key!).list({ [LABEL]: mine })).toEqual([])
  }, 2_400_000)
})
