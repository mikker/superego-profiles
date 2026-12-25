// A thread's whole life on a VM against real Cubicle, in a daemon of its own: started from a small project's commit, its
// .agents/setup run, a model picked that isn't there, an agent at work, put to sleep and left so, written to and woken,
// everything stopped for a last look and brought back, archived with what it hadn't committed; two archived from their
// sleep; then another given up halfway. Skipped unless CUBICLE_LIVE_KEY is set; CM_SUPEREGO names the Superego checkout
// whose main the VMs get (CM_RELEASE=1: the newest release), CM_ENVIRONMENT the Cubicle environment with a model key. A few
// cents, some 18 minutes; every Box and template it made is deleted at the end, whatever happened, and what couldn't be is named.
//
// It says what an archive takes of a VM that sleeps, woken for it and not; CM_ASLEEP=1 for that alone, some 6 minutes.
//
//   CUBICLE_LIVE_KEY=cbk_… CM_SUPEREGO=~/dev/superego CM_ENVIRONMENT=superego \
//     superego extension test "$PWD/whole.live.test.ts" --timeout 2500
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ThreadInfo } from 'superego'
import { testDaemon, type TestDaemon } from 'superego/testing'
import { cubicle } from './cubicle.ts'
import { cloudMachinesExtension } from './daemon.ts'
import type { Engine } from './engine.ts'
import { ACTIONS, KEY, LABEL, PROJECT, RECORD_LABEL } from './shared.ts'
import { at, repo } from './test-world.ts'

const key = process.env.CUBICLE_LIVE_KEY
const superegoRepo = (process.env.CM_SUPEREGO ?? '~/dev/superego').replace(/^~/, homedir())
const environment = process.env.CM_ENVIRONMENT ?? 'superego'
const began = Date.now()
const say = (what: string, answer: unknown = '') => console.log(`live +${Math.round((Date.now() - began) / 1000)}s: ${what}${answer === '' ? '' : `: ${typeof answer === 'string' ? answer : JSON.stringify(answer)}`}`)
type Job = { id: string; token: string; what: string; state: 'running' | 'asking' | 'failed'; title: string; detail?: string; items?: string[]; choices?: { id: string; label: string; pick?: string; cancel?: true }[] }

describe.skipIf(!key)('a thread’s whole life on a VM, live', () => {
  const daemons: TestDaemon[] = []
  const folders: string[] = []
  const servers: Server[] = []
  let engine: Engine | undefined
  let mine = ''

  // What it made, by its own record and by what Cubicle lists (a run that failed early included), then listed again. Part
  // of the test, in its time: a Box can be a while going, and the runner gives a hook of its own 30 seconds.
  const cleanUp = async () => {
    const c = cubicle(key!)
    const kept = engine?.kept()
    const templates = new Set(kept?.templates.map((t) => t.snapshot) ?? [])
    for (const m of kept?.machines ?? []) if (m.boxId) mine ||= (await c.get(m.boxId).catch(() => undefined))?.labels[LABEL] ?? ''
    for (const d of daemons.reverse()) await d.close().catch((error) => console.error('live: closing a daemon:', error))
    for (const server of servers) server.close()
    for (const folder of folders) await rm(folder, { recursive: true, force: true })
    const boxes = async () => mine ? await c.list({ [LABEL]: mine }) : []
    for (const box of await boxes()) await c.remove(box.id).catch((error) => console.error(`live: deleting ${box.name}: ${error}`))
    for (const id of templates) await c.snapshotRemove(id).catch((error) => console.error(`live: deleting snapshot ${id}: ${error}`))
    const left = [...(await boxes()).map((b) => `Box ${b.name}`), ...(await c.snapshots()).filter((x) => templates.has(x.id)).map((x) => `snapshot ${x.name}`)]
    if (!mine && kept?.machines.length) left.push('a Box whose label could not be read: look in the dashboard')
    if (left.length) throw new Error(`live: STILL THERE, delete by hand: ${left.join('; ')}`)
    say('cleaned up, and nothing of it is listed any more')
  }

  it('starts, works, sleeps, wakes, is looked at a last time and goes on, and is archived; another is given up', async () => {
    try { await live() } finally { await cleanUp() }
  }, 2_400_000)

  async function live() {
    const farm = await repo({
      'README.md': '# farm\n', '.gitignore': 'config/\n',
      '.agents/setup': '#!/usr/bin/env bash\nset -e\nmkdir -p config\necho made > config/local\necho "setup ran, cloud=$SUPEREGO_CLOUD"\n',
      '.agents/resume': '#!/usr/bin/env bash\ndate >> ~/resumed\n',
    }, ['.agents/setup', '.agents/resume'])
    folders.push(farm)
    const c = cubicle(key!)
    // `superego` is the command its links run there: the app's id, a test's own unless named. The VM's Superego takes
    // its last orders only from a home of the same app.
    const app = { appId: 'superego' }
    const other = await testDaemon({ ...app, model: 'echo' })
    daemons.push(other)
    const ways = new Map<string, string>()
    const reached: { at: number; state: string | undefined }[] = []
    const home = await testDaemon({
      ...app, model: 'echo', extensions: [cloudMachinesExtension({ engine: (e) => { engine = e } })],
      // A test daemon links to an owned machine as to a test daemon of this computer's: here, over real ssh, as the app does.
      owned: (target) => ({ app: other.app, dataDir: ways.get(target) ?? overSsh(target) }) as TestDaemon,
      linked: (target) => { void c.get(target.split('@')[0]!).then((b) => { reached.push({ at: Date.now(), state: b?.state }) }, () => {}) },
    })
    /** A folder standing for the daemon at `target`: its socket's other end is `ssh <target> superego connect --start`. */
    function overSsh(target: string) {
      const dir = mkdtempSync(join(tmpdir(), 'cml-'))
      folders.push(dir)
      ways.set(target, dir)
      const socket = join(dir, 's')
      const server = createServer((conn) => {
        const ssh = spawn('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=15', '--', target, 'superego connect --start'], { stdio: ['pipe', 'pipe', 'pipe'] })
        let why = ''
        ssh.stderr.on('data', (chunk) => { why = `${why}${chunk}`.slice(-500) })
        conn.pipe(ssh.stdin)
        ssh.stdout.pipe(conn)
        ssh.stdin.on('error', () => {})
        conn.on('error', () => {})
        conn.on('close', () => ssh.kill())
        ssh.on('close', (code) => { if (code && !conn.destroyed) say(`ssh ended (${code})`, why.trim()); conn.destroy() })
      })
      servers.push(server)
      server.listen(socket)
      writeFileSync(join(dir, 'test-socket'), socket)
      return dir
    }
    daemons.push(home)
    await home.setSecret(KEY.cubicle, key!)
    if (!process.env.CM_RELEASE) await home.dispatch('settings.set', { key: KEY.fromSource, value: true })
    await home.dispatch('settings.set', { key: KEY.superego, value: superegoRepo })
    const project = await home.dispatch<{ id: string }>('project.create', { path: farm, name: 'Farm' })
    await home.until(async () => home.dispatch('project.update', { id: project.id, settings: { [PROJECT.environment]: environment, [PROJECT.size]: 'small' } }).then(() => true, () => false), 'the environment offered', 30_000)
    await home.until(async () => (await home.dispatch<{ id: string }[]>('place.list', { cwd: farm })).some((p) => p.id === 'cloud-machines.cubicle'), 'the place offered', 30_000)

    const jobs = await home.watch<Record<string, Job>>('jobs')
    let last = ''
    /** Until `done`, telling each step; a failure ends it, a question is answered by `answers` (its choice's id, or a value picked). */
    const follow = async (done: () => boolean | Promise<boolean>, what: string, minutes: number, answers: (job: Job) => { choice: string; value?: string } | undefined = () => undefined) => {
      const answered = new Set<string>()
      await home.until(async () => {
        for (const job of Object.values(jobs.value ?? {})) {
          const now = `${job.what} ${job.state}: ${job.title}${job.detail ? ` (${job.detail})` : ''}`
          if (now !== last) say(last = now)
          if (job.state === 'failed') {
            const { text } = await home.dispatch<{ text: string }>('job.log', { job: job.id }).catch(() => ({ text: '' }))
            throw new Error(`${now}\n${text.slice(-2500)}`)
          }
          if (job.state !== 'asking' || answered.has(job.token)) continue
          const answer = answers(job)
          if (!answer) throw new Error(`Asked, and nothing to say: ${now} ${JSON.stringify(job.choices)}`)
          answered.add(job.token)
          say(`answering ${answer.choice}`, job.items ?? job.choices?.map((x) => x.label))
          await home.dispatch('job.answer', { job: job.id, token: job.token, ...answer })
        }
        return done()
      }, what, minutes * 60_000)
    }
    const whereIs = (thread: string) => home.dispatch<{ machine: string; thread: string } | null>('thread.where', { machine: 'local', thread })

    // CM_ASLEEP=1: only the archives of VMs that sleep.
    const all = !process.env.CM_ASLEEP
    if (all) {
      // 1. Started, with a model that isn't there.
      say('what’s known of it', await home.dispatch('place.describe', { place: 'cloud-machines.cubicle', cwd: farm, project: project.id }))
      const start = await home.call<ThreadInfo>('thread.start', {
        cwd: farm, title: 'Feed them', place: 'cloud-machines.cubicle', requestId: 'live-1', model: 'openrouter/none/such',
        prompt: 'Run these with bash, then answer "fed": `echo oats > food.txt && git add food.txt && git commit -m "Oats"`; `echo maybe > loose.txt`; `(setsid sleep 3000 > /dev/null 2>&1 &)`.',
      })
      const gone = async () => { const to = await whereIs(start.id); return to !== null && to.machine !== 'local' }
      await follow(gone, 'the thread there', 20, (job) => {
        const cheap = job.choices?.find((x) => /haiku|flash|mini/i.test(x.label)) ?? job.choices?.find((x) => !x.pick && !x.cancel)
        return cheap && { choice: cheap.id }
      })
      const { machine, thread } = (await whereIs(start.id))!
      const rec = engine!.kept().machines[0]!
      const box = rec.boxId!
      mine = (await c.get(box))!.labels[LABEL]!
      say('there', { machine, thread, box, steps: rec.steps.map((s) => `${s.step}: ${s.note ?? s.state}`), warnings: rec.warnings })
      const relay = <T>(method: string, params: unknown = {}) => home.call<T>('relay.call', { machine, method, params })
      const status = async () => (await relay<ThreadInfo[]>('thread.list')).find((t) => t.id === thread)?.status.state
      const read = async () => (await relay<{ answer?: string }>('thread.read', { thread })).answer ?? ''
      const settled = async (what: string) => {
        await home.until(async () => ['done', 'idle', 'error'].includes(await status().catch(() => '') ?? ''), what, 240_000)
        expect(await status(), await relay<{ text?: string }>('thread.lastAnswer', { thread }).then(JSON.stringify, String)).not.toBe('error')
      }
      await settled('its work done')
      const on = async (script: string) => (await c.exec(box, ['bash', '-c', script])).stdout.trim()
      say('on it', await on('cd ~/dev/farm && git status --short --branch && git log --oneline -3 && cat ~/resumed'))
      expect(await on('cd ~/dev/farm && git branch --show-current')).toBe('feed-them')

      // 2. Asleep, and left so.
      await home.dispatch(ACTIONS.sleep, { id: rec.id })
      await home.until(async () => (await c.get(box))?.state === 'asleep', 'asleep', 120_000)
      say('asleep')
      // Read from the copy here.
      expect(await read()).toMatch(/fed/i)
      const asleep = Date.now()
      await new Promise((r) => setTimeout(r, 60_000))
      // Nothing of home's reached for it, which Cubicle's gateway would have started it for.
      expect(reached.filter((x) => x.at > asleep)).toEqual([])
      expect((await c.get(box))!.state).toBe('asleep')

      // 3. Written to: woken, and answered.
      const woke = Date.now()
      await relay('thread.send', { thread, text: 'Answer with the output of `cat food.txt` and nothing else.', requestId: 'live-2' })
      await home.until(async () => (await c.get(box))?.state === 'running', 'woken', 120_000)
      await home.until(async () => (await read().catch(() => '')).includes('oats'), 'answered', 240_000)
      say(`answered ${Math.round((Date.now() - woke) / 1000)}s after it was written to`)

      // 4. Archived. What it left is committed; then, as everything's stopped for the last look, a service of its user's writes
      // a file: not what was agreed to, so all of it is put back, Superego too, and it's asked again; then its branch is here.
      await on('mkdir -p ~/.config/systemd/user && printf "[Service]\\nExecStart=/bin/sleep 3000\\nExecStop=/bin/sh -c \\"echo late > /home/cubicle/dev/farm/late.txt\\"\\n" > ~/.config/systemd/user/late.service && export XDG_RUNTIME_DIR=/run/user/$(id -u) && systemctl --user daemon-reload && systemctl --user start late')
      await relay('thread.archive', { thread })
      const asked: string[] = []
      await follow(async () => (await c.get(box)) === null && !Object.keys(jobs.value ?? {}).length, 'archived', 15, (job) => { asked.push(...job.items ?? []); return { choice: 'commit' } })
      expect(asked).toEqual(['loose.txt', 'late.txt'])
      expect(await at(farm, 'show', 'feed-them:late.txt')).toBe('late')
      expect(await at(farm, 'log', '--format=%s', 'main..feed-them')).toBe('Work in progress: Feed them\nWork in progress: Feed them\nOats')
      expect(await at(farm, 'show', 'feed-them:loose.txt')).toBe('maybe')
      const ended = JSON.stringify(await home.call('thread.archived', {}))
      expect(ended).toContain('feed-them is on this computer')
      say('archived', { commits: await at(farm, 'log', '--oneline', 'main..feed-them'), left: engine!.kept().machines.length })
    }

    // 5. Two more, each put to sleep with all it has brought here first. One is started and paused behind this computer's back (ssh, its idle timer),
    // so it's woken to be archived, as any was before; the other is archived as it sleeps.
    const { owner } = engine!
    const took: Record<string, number> = {}
    const timed = <A extends unknown[], R>(name: string, f: (...args: A) => Promise<R>) => async (...args: A) => {
      const at = Date.now()
      try { const answer = await f(...args); if (name === 'stop') say('stop answered', JSON.stringify(answer ?? null)); return answer } finally { took[name] = (Date.now() - at) / 1000 }
    }
    Object.assign(owner, { pack: timed('pack', owner.pack), stop: timed('stop', owner.stop) })
    const seconds: Record<string, number> = {}
    for (const [title, branch, behind] of [['Water them', 'water-them', true], ['Shear them', 'shear-them', false]] as const) {
      const begun = await home.call<ThreadInfo>('thread.start', {
        cwd: farm, title, place: 'cloud-machines.cubicle', requestId: `live-${branch}`, model: 'openrouter/none/such',
        prompt: `Run this with bash, then answer "done": \`echo ${branch} > ${branch}.txt && git add . && git commit -m "${branch}"\`.`,
      })
      await follow(async () => { const to = await whereIs(begun.id); return to !== null && to.machine !== 'local' }, `${title} there`, 20, (job) => {
        const cheap = job.choices?.find((x) => /haiku|flash|mini/i.test(x.label)) ?? job.choices?.find((x) => !x.pick && !x.cancel)
        return cheap && { choice: cheap.id }
      })
      const to = (await whereIs(begun.id))!
      const mineNow = engine!.kept().machines.find((m) => m.link === to.machine)!
      const vm = mineNow.boxId!
      mine ||= (await c.get(vm))!.labels[LABEL]!
      const there = <T>(method: string, params: unknown = {}) => home.call<T>('relay.call', { machine: to.machine, method, params })
      await home.until(async () => ['done', 'error'].includes((await there<ThreadInfo[]>('thread.list').catch(() => [])).find((t) => t.id === to.thread)?.status.state ?? ''), `${title} done`, 240_000)
      const run = async (script: string) => (await c.exec(vm, ['bash', '-c', script])).stdout.trim()
      say('what runs there', await run('ps -eo pid,ppid,user,tty,cgroup:80,args --no-headers | grep -v "\\[" | grep -v udev | cut -c1-230'))
      const down = async () => {
        const at = Date.now()
        await home.dispatch(ACTIONS.sleep, { id: mineNow.id })
        await home.until(async () => (await home.call<{ value: { id: string; state: string; sleep?: { pausing?: boolean } }[] }>('machines.watch', {})).value.some((m) => m.id === to.machine && m.state === 'asleep' && !m.sleep?.pausing), 'asleep', 120_000)
        say(`asleep in ${((Date.now() - at) / 1000).toFixed(1)}s`, { ...took, log: await home.call<{ text: string }>('cloud-machines.log', { id: mineNow.id, kind: 'create' }).then((l) => l.text.split('\n').filter((x) => x.startsWith('Asleep')).join('; ')) })
      }
      await down()
      expect(await at(farm, 'branch', '--list', branch)).toBe('')
      expect(await at(farm, 'for-each-ref', '--format=%(refname)', 'refs/superego/asleep')).toContain(branch)
      const woken = Date.now()
      await home.dispatch('machine.wake', { id: to.machine })
      say(`up again in ${((Date.now() - woken) / 1000).toFixed(1)}s`)
      await down()
      expect((await owner.slept(to.machine))!).toBe(String((await c.get(vm))!.expiresAt))
      if (behind) {
        // By Cubicle's ssh gateway, which starts it; and it's paused by its own idle timer.
        const sign = await owner.slept(to.machine)
        await c.setIdle(vm, 60)
        const by = spawn('ssh', ['-a', '-x', '-T', '-o', 'BatchMode=yes', '--', `${vm}@ssh.cubicle.sh`, 'cd ~/dev/farm && echo more > more.txt && git add . && git -c user.name=t -c user.email=t@t commit -qm more'], { stdio: 'inherit' })
        expect(await new Promise((r) => by.on('exit', r))).toBe(0)
        say('Superego there, started behind its back', await run('ps -o stat= -p $(XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user show --value -p MainPID superego.service); ls ~/.superego-cloud/held 2>&1'))
        await home.until(async () => { const b = await c.get(vm); return b?.state === 'asleep' && b.expiresAt !== null }, 'paused by its idle timer', 300_000)
        say('its sign, before and after', [sign, await owner.slept(to.machine)])
        expect(await owner.slept(to.machine)).not.toBe(sign)
      }
      const links = reached.length
      const said: string[] = []
      const since = Date.now()
      let kept: number | undefined
      await there('thread.archive', { thread: to.thread })
      await follow(async () => {
        for (const job of Object.values(jobs.value ?? {})) { const now = `${job.title}: ${job.detail ?? ''}`; if (said.at(-1) !== now) said.push(now); if (job.what === 'delete') kept ??= Date.now() }
        return (await c.get(vm)) === null && !Object.keys(jobs.value ?? {}).length
      }, 'archived', 15)
      seconds[behind ? 'woken' : 'asleep'] = ((kept ?? Date.now()) - since) / 1000
      say(`${title}: archived in ${seconds[behind ? 'woken' : 'asleep']!.toFixed(1)}s, deleted in ${((Date.now() - since) / 1000).toFixed(1)}s`, said)
      expect(said.some((x) => x.includes('Waking'))).toBe(behind)
      if (!behind) expect(reached).toHaveLength(links)
      expect(await at(farm, 'log', '-1', '--format=%s', branch)).toBe(behind ? 'more' : branch)
      expect(await at(farm, 'for-each-ref', 'refs/superego/asleep')).toBe('')
    }
    say('archived in, seconds', seconds)

    if (!all) return
    // 6. Another, given up as it's made: nothing of it is left.
    const second = await home.call<ThreadInfo>('thread.start', { cwd: farm, title: 'Never mind', prompt: 'hello', place: 'cloud-machines.cubicle', requestId: 'live-4' })
    await home.until(() => Boolean(engine!.kept().machines[0]?.boxId), 'its Box', 120_000)
    const label = engine!.kept().machines[0]!.id
    const job = Object.values(jobs.value!).find((x) => x.what === 'start')!
    await home.dispatch('job.answer', { job: job.id, token: job.token, choice: job.choices!.find((x) => x.cancel)!.id })
    await home.until(async () => engine!.kept().machines.length === 0 && (await c.list({ [LABEL]: mine, [RECORD_LABEL]: label })).length === 0, 'nothing left of it', 180_000)
    say('given up', { start: second.id })
    expect(await c.list({ [LABEL]: mine })).toEqual([])
  }
})
