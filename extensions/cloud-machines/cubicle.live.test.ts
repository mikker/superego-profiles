// The Cubicle client against the real API, skipped unless CUBICLE_LIVE_KEY is set (an org key with write scope). It
// spends a little (one small Box for a few minutes, one snapshot) and deletes everything it made, labelled
// `superego-cloud-machines=live-test`, even when it fails. What it checks is what the fake assumes: labels and their
// filter, Idempotency-Key on create, a disk-only snapshot cloned with its labels passed again, commands waited for
// and streamed, the setup runner's guard and systemd unit on debian-cloud, pause and start, delete.
//
//   CUBICLE_LIVE_KEY=cbk_… superego extension test "$PWD/cubicle.live.test.ts" --timeout 900
import { afterAll, expect, it } from 'vitest'
import { cubicle } from './cubicle.ts'
import { guarded } from './engine.ts'
import { scriptArgv } from './local.ts'
import { LABEL } from './shared.ts'

const key = process.env.CUBICLE_LIVE_KEY
const live = key ? it : it.skip
const labels = { [LABEL]: 'live-test' }
const made: { boxes: string[]; snapshots: string[] } = { boxes: [], snapshots: [] }
const run = Date.now().toString(36)

afterAll(async () => {
  if (!key) return
  const c = cubicle(key)
  for (const id of made.boxes) await c.remove(id).catch((error) => console.error(`live: deleting Box ${id}: ${error}`))
  for (const id of made.snapshots) await c.snapshotRemove(id).catch((error) => console.error(`live: deleting snapshot ${id}: ${error}`))
  const left = await c.list(labels)
  if (left.length) console.error(`live: still labelled live-test: ${left.map((b) => b.name).join(', ')}`)
}, 300_000)

live('creates, runs, snapshots, clones, pauses and deletes as the extension assumes', async () => {
  const c = guarded(cubicle(key!), 'live-test', (id) => made.snapshots.includes(id))
  const limits = await c.limits()
  console.log(`live: snapshots allowed ${limits.snapshots}, sizes ${limits.sizes.join(', ')}; environments ${(await c.environments()).join(', ') || 'none'}`)
  const box = { name: `sgcm-live-${run}`, size: 'small', labels, idleSeconds: 120, key: `live-${run}` }
  const first = await c.create(box)
  made.boxes.push(first.id)
  expect((await c.create(box)).id).toBe(first.id)
  expect(first.sshTarget).toBe(`${first.id}@ssh.cubicle.sh`)
  expect((await c.list({})).map((b) => b.id)).toContain(first.id)

  expect((await c.exec(first.id, scriptArgv('claim.sh', first.id))).exitCode).toBe(0)
  const probe = await c.exec(first.id, ['bash', '-c', 'echo $HOME; id -un; command -v git python3 node rg lsof || true; systemctl --user show-environment >/dev/null 2>&1 && echo user-systemd'])
  console.log(`live: debian-cloud says\n${probe.stdout}`)
  expect(probe.stdout).toContain('/home/cubicle')

  // The setup runner: refused without the Box's own name for itself, run in a transient unit with it.
  await c.exec(first.id, ['bash', '-c', 'mkdir -p ~/dev/app/.agents && printf "#!/usr/bin/env bash\\necho setup ok \\$SUPEREGO_CLOUD\\nsleep 600 &\\n" > ~/dev/app/.agents/setup && chmod +x ~/dev/app/.agents/setup'])
  expect((await c.exec(first.id, scriptArgv('setup.sh', 'dev/app', '60'))).exitCode).toBe(97)
  const setup = await c.run(first.id, scriptArgv('setup.sh', 'dev/app', '60'), { env: { SUPEREGO_CLOUD_BOX: first.id }, timeoutSeconds: 180 })
  let out = ''
  for await (const chunk of c.output(first.id, setup.id, 0)) out += Buffer.from(chunk).toString()
  console.log(`live: setup said\n${out}`)
  expect(out).toContain('setup ok 1')
  expect(await c.command(first.id, setup.id)).toMatchObject({ state: 'complete', exitCode: 0 })
  expect((await c.exec(first.id, ['bash', '-c', 'pgrep -f "sleep 600" || echo none'])).stdout.trim()).toBe('none')

  const snap = await c.snapshot(first.id, `sgcm-live-${run}`, `live-snap-${run}`)
  made.snapshots.push(snap.id)
  for (let s = snap; s.state !== 'complete'; s = (await c.snapshotGet(snap.id))!) {
    expect(s.state).not.toBe('failed')
    await new Promise((r) => setTimeout(r, 3000))
  }
  const clone = await c.create({ ...box, name: `sgcm-live-${run}-2`, key: `live-${run}-2`, template: snap.id })
  made.boxes.push(clone.id)
  expect(clone.labels).toEqual(labels)
  expect((await c.exec(clone.id, ['cat', '/home/cubicle/.superego-cloud/box'])).stdout.trim()).toBe(first.id)

  expect((await c.pause(first.id)).state).toBe('asleep')
  expect((await c.start(first.id)).state).toBe('running')
  await c.remove(clone.id)
  expect(await c.get(clone.id)).toBeNull()
}, 900_000)
