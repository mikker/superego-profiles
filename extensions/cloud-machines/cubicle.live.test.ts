// Cubicle's real API, skipped unless CUBICLE_LIVE_KEY is set (an org API key with write scope). It spends a little:
// two small Boxes for a few minutes each, one snapshot. Everything it makes is named `sgcm-live-…` and its Boxes
// labelled `superego-cloud-machines=live-test`; it deletes all of those before it starts (and refuses to start if it
// can't list or delete them) and after it ends, saying what it couldn't. Each check is a test of its own, its answers
// printed (`live: …`), in the order a failure costs least: nothing made; one Box; one Box left idle for its timer.
//
//   cd extensions/cloud-machines
//   CUBICLE_LIVE_KEY=cbk_… superego extension test "$PWD/cubicle.live.test.ts" --timeout 1200
//
// The ssh checks use your own key (registered with Cubicle) and pin the gateway's key in a known_hosts of their own.
import { spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { API, cubicle } from './cubicle.ts'
import { guarded } from './engine.ts'
import { pinHostKey, scriptArgv } from './local.ts'
import { ended, type Box, type Provider } from './provider.ts'
import { LABEL } from './shared.ts'

const key = process.env.CUBICLE_LIVE_KEY
const labels = { [LABEL]: 'live-test' }
const PREFIX = 'sgcm-live-'
const run = Date.now().toString(36)
const say = (what: string, answer: unknown) => console.log(`live: ${what}: ${typeof answer === 'string' ? answer : JSON.stringify(answer, null, 2)}`)

/** Every Box and snapshot the live test makes, wherever an earlier run left them: deleted, what couldn't be said. */
async function sweep(c: Provider) {
  const left: string[] = []
  for (const box of await c.list(labels)) await c.remove(box.id).catch((error) => left.push(`Box ${box.name}: ${error}`))
  for (const s of (await c.snapshots()).filter((x) => x.name.startsWith(PREFIX))) {
    await c.snapshotRemove(s.id).catch((error) => left.push(`snapshot ${s.name}: ${error}`))
  }
  return left
}

const raw = async (path: string) => {
  const response = await fetch(new URL(path, API), { headers: { authorization: `Bearer ${key}` }, redirect: 'manual' })
  return { status: response.status, body: await response.json().catch(() => null) as any }
}

describe.skipIf(!key)('Cubicle, live', () => {
  const c = () => cubicle(key!)
  const g = () => guarded(c(), 'live-test', (id) => id.length > 0)
  let box: Box
  let knownHosts: string
  let gateway: { host: string; publicKey: string } | null

  beforeAll(async () => {
    // Refuses to start unless it can see and clear what an earlier run left.
    const left = await sweep(c())
    if (left.length) throw new Error(`live: couldn't clean up before starting: ${left.join('; ')}`)
    knownHosts = join(await mkdtemp(join(tmpdir(), 'cm-live-')), 'known_hosts')
  }, 300_000)

  afterAll(async () => {
    const left = await sweep(c()).catch((error) => [`listing: ${error}`])
    if (left.length) console.error(`live: COULD NOT DELETE (do it by hand: cubicle boxes rm / cubicle snapshots rm): ${left.join('; ')}`)
    else say('cleaned up', 'every Box labelled live-test and every sgcm-live- snapshot deleted')
  }, 600_000)

  // 1. Nothing made.
  it('1a. /v1/me: plan, quotas, the ssh gateway and its key', async () => {
    const me = await raw('/v1/me')
    say('/v1/me', { status: me.status, orgs: me.body?.orgs?.map((o: any) => ({ name: o.name, plan: o.plan, quotas: o.quotas })), sshGateway: me.body?.sshGateway, apiKey: me.body?.apiKey && { scope: me.body.apiKey.scope } })
    gateway = await c().hostKey()
    expect(gateway?.publicKey).toMatch(/^ssh-/)
  })

  it('1b. environments, without and with ?limit=200', async () => {
    const org = (await raw('/v1/me')).body.orgs[0].name
    const plain = await raw(`/v1/orgs/${encodeURIComponent(org)}/environments`)
    const limited = await raw(`/v1/orgs/${encodeURIComponent(org)}/environments?limit=200`)
    say('environments', { plain: { status: plain.status, names: plain.body?.items?.map((e: any) => e.name), next: plain.body?.next }, withLimit: { status: limited.status, error: limited.body?.error } })
    expect(plain.status).toBe(200)
    // Their variables' names, and no value of one marked secret.
    say('as the client gives them', await c().environments())
    for (const v of plain.body.items.flatMap((e: any) => e.variables)) { if (v.secret) expect(v).not.toHaveProperty('value') }
  })

  it('1c. Boxes labelled live-test: none', async () => {
    const mine = await c().list(labels)
    say('labelled live-test', mine.map((b) => b.name))
    expect(mine).toEqual([])
  })

  // 2. One Box.
  it('2a. a small Box: made once for one Idempotency-Key, waited for apart, labelled', async () => {
    const spec = { name: `${PREFIX}${run}`, size: 'small', labels, idleSeconds: 600, key: `live-${run}` }
    const made = await g().create(spec)
    say('create answered', { state: made.state })
    box = await g().running(made.id)
    expect((await g().create(spec)).id).toBe(box.id)
    expect(box.sshTarget).toBe(`${box.id}@ssh.cubicle.sh`)
    expect((await c().list(labels)).map((b) => b.id)).toEqual([box.id])
  }, 600_000)

  it('2b. what a command gets: its environment, XDG_RUNTIME_DIR, systemd --user with and without it, cubicle-env', async () => {
    const probe = await g().exec(box.id, ['bash', '-c', [
      'echo "--- env"; env | sort',
      'echo "--- XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-unset}"',
      'echo "--- daemon-reload as given:"; systemctl --user daemon-reload 2>&1 && echo ok',
      'echo "--- daemon-reload with XDG_RUNTIME_DIR=/run/user/$(id -u):"; XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user daemon-reload 2>&1 && echo ok',
      'echo "--- linger:"; loginctl show-user "$(id -un)" -p Linger 2>&1',
      'echo "--- cubicle-env: $(command -v cubicle-env || echo none)"',
      'echo "--- tools:"; for t in git python3 node npm rg lsof jq; do printf "%s=%s\\n" "$t" "$(command -v $t || echo none)"; done',
    ].join('; ')], { timeoutSeconds: 60 })
    say('command environment', probe.stdout)
  }, 120_000)

  it('2c. a process a command starts in the background outlives it (.agents/resume relies on it)', async () => {
    await g().exec(box.id, ['bash', '-c', 'setsid bash -c "sleep 120" < /dev/null > /dev/null 2>&1 & echo started'])
    await new Promise((r) => setTimeout(r, 5_000))
    const after = await g().exec(box.id, ['bash', '-c', 'pgrep -f "[s]leep 120" > /dev/null && echo alive || echo gone'])
    say('background process after its command ended', after.stdout.trim())
    expect(after.stdout.trim()).toBe('alive')
  }, 120_000)

  it('2d. the setup runner: refused unclaimed; claimed, run in a transient unit, its leftovers stopped', async () => {
    await g().exec(box.id, scriptArgv('claim.sh', box.id))
    // As install-base.sh does, before any setup runs.
    const bus = await g().exec(box.id, ['bash', '-c', 'sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq dbus-user-session > /dev/null 2>&1; sudo loginctl enable-linger "$(id -un)"; export XDG_RUNTIME_DIR=/run/user/$(id -u); for _ in $(seq 20); do systemctl --user daemon-reload && break; sleep 0.5; done; systemctl --user start dbus.socket && echo up'])
    say('the user manager’s bus', bus.stdout.trim())
    await g().exec(box.id, ['bash', '-c', 'mkdir -p ~/dev/app/.agents && printf "#!/usr/bin/env bash\\necho setup ok \\$SUPEREGO_CLOUD\\nsleep 600 &\\n" > ~/dev/app/.agents/setup && chmod +x ~/dev/app/.agents/setup'])
    const refused = await g().exec(box.id, scriptArgv('setup.sh', 'dev/app', '60'))
    say('setup without the Box naming itself', { exit: refused.exitCode })
    const setup = await g().run(box.id, scriptArgv('setup.sh', 'dev/app', '60'), { env: { SUPEREGO_CLOUD_BOX: box.id }, timeoutSeconds: 180 })
    let out = ''
    for await (const chunk of g().output(box.id, setup.id, 0)) out += Buffer.from(chunk).toString()
    say('setup said', out)
    say('setup ended', await g().command(box.id, setup.id))
    const leftover = (await g().exec(box.id, ['bash', '-c', 'pgrep -f "[s]leep 600" || echo none'])).stdout.trim()
    say('its leftover sleep', leftover)
    expect(refused.exitCode).toBe(97)
    expect(out).toContain('setup ok 1')
    expect(leftover).toBe('none')
  }, 300_000)

  it('2g. everything of the user’s stopped before a last look, a container of root’s held still with what runs it, from a command that survives it; and what was held goes on', async () => {
    const on = (script: string) => g().exec(box.id, ['bash', '-c', `export XDG_RUNTIME_DIR=/run/user/$(id -u); ${script}`], { timeoutSeconds: 60 })
    say('a command’s cgroup', (await on('cat /proc/self/cgroup')).stdout.trim())
    const started = await on('sudo systemd-run --quiet --unit=cm-probe-system sleep 611; systemd-run --user --quiet --unit=cm-probe-user sleep 612; setsid sudo sleep 613 > /dev/null 2>&1 < /dev/null & sleep 1; pgrep -ax sleep')
    say('started', started.stdout.trim())
    expect(started.stdout.trim().split('\n')).toHaveLength(3)
    // A container that writes into a checkout, gone for good if it were stopped (--rm). Its image is made of what's here.
    const container = await on('mkdir -p ~/dev/app; cd /; tar -ch bin/bash bin/sleep $(ldd /bin/bash /bin/sleep | grep -o "/lib[^ ]*" | sort -u | sed "s,^/,,") | sudo docker import - cm-probe > /dev/null && sudo docker run -d --rm --name cm-probe -v ~/dev/app:/app cm-probe /bin/bash -c "while :; do echo x >> /app/from-a-container; /bin/sleep 0.1; done"; sleep 2; wc -c < ~/dev/app/from-a-container; for p in $(pgrep -f "[f]rom-a-container"); do echo "$p $(ps -o user=,stat= -p $p) $(cat /proc/$p/cgroup)"; done')
    say('a container', container.stdout.trim())
    expect(container.stdout).toContain('docker-')
    const quiet = await g().exec(box.id, scriptArgv('quiet.sh'), { timeoutSeconds: 60, env: { SUPEREGO_CLOUD_BOX: box.id } })
    say('quiet.sh', { exit: quiet.exitCode, out: quiet.stdout })
    expect(quiet.exitCode).toBe(0)
    const left = await on('pgrep -af "[s]leep 61[12]" || echo none; echo ---; a=$(wc -c < ~/dev/app/from-a-container); sleep 2; echo "written since: $(($(wc -c < ~/dev/app/from-a-container) - a))"; echo ---; ps -eo pid,stat,user,args | awk \'$2 ~ /^T/\'; echo ---; cat ~/.superego-cloud/stopped ~/.superego-cloud/held-still')
    say('what is left, what it stopped, and what it holds still', left.stdout.trim())
    expect(left.stdout).toMatch(/^none\n/)
    expect(left.stdout).toContain('written since: 0\n')
    // Not come back by itself, as a lingering user's manager would.
    expect(left.stdout).not.toContain('systemd --user')
    expect(left.stdout).toContain('cm-probe-system.service')
    // Called off: Superego isn't on this one, so that's all that fails to start.
    const revive = await g().exec(box.id, scriptArgv('revive.sh'), { timeoutSeconds: 60, env: { SUPEREGO_CLOUD_BOX: box.id } })
    say('revive.sh', { exit: revive.exitCode, out: revive.stdout.trim().split('\n').slice(-3) })
    const back = await on('systemctl --user is-active default.target; a=$(wc -c < ~/dev/app/from-a-container); sleep 2; echo "written since: $(($(wc -c < ~/dev/app/from-a-container) - a))"; sudo docker ps --format "{{.Names}} {{.Status}}"; pgrep -af "[s]leep 613"; ps -eo stat= | grep -c ^T; sudo docker stop -t 1 cm-probe')
    say('and again', back.stdout.trim())
    expect(back.stdout).toMatch(/^active\n/)
    expect(back.stdout).toMatch(/written since: [1-9]/)
    expect(back.stdout).toMatch(/cm-probe Up/)
    expect(back.stdout).toContain('sleep 613')
    expect(back.stdout).toMatch(/\n0\n/)
  }, 400_000)

  it('2e. a disk-only snapshot, a Box made from it (labels passed again), and whether it survives its Box being deleted', async () => {
    const snap = await g().snapshot(box.id, `${PREFIX}${run}`, `live-snap-${run}`)
    for (let s = snap; s.state !== 'complete'; s = (await g().snapshotGet(snap.id))!) {
      expect(s.state).not.toBe('failed')
      await new Promise((r) => setTimeout(r, 3000))
    }
    const clone = await g().running((await g().create({ name: `${PREFIX}${run}-2`, size: 'small', labels, idleSeconds: 600, key: `live-${run}-2`, template: snap.id })).id)
    say('clone', { labels: clone.labels, marker: (await g().exec(clone.id, ['cat', '/home/cubicle/.superego-cloud/box'])).stdout.trim() })
    expect(clone.labels).toEqual(labels)
    await g().remove(box.id)
    say('snapshot after its Box was deleted', await c().snapshotGet(snap.id).then((s) => s?.state ?? 'gone (404)'))
    await g().pause(clone.id)
    say('pause then start', (await g().start(clone.id)).state)
    await g().remove(clone.id)
  }, 900_000)

  it('2f. a short start and pause put off the day a paused Box is deleted', async () => {
    const spec = { name: `${PREFIX}${run}-rest`, size: 'small', labels, idleSeconds: 600, key: `live-${run}-rest` }
    const { id } = await g().running((await g().create(spec)).id)
    // Said some seconds after the pause, not with it.
    const expiry = async () => {
      for (let i = 0; i < 30; i++) {
        const at = (await c().get(id))?.expiresAt
        if (at) return at
        await new Promise((r) => setTimeout(r, 3_000))
      }
      throw new Error('no expiresAt 90 s after the pause')
    }
    await g().pause(id)
    const first = await expiry()
    await new Promise((r) => setTimeout(r, 30_000))
    await g().pause(id)
    const again = await expiry()
    const started = await g().start(id)
    await g().pause(id)
    const second = await expiry()
    say('deleted at', { paused: new Date(first), pausedAgain: new Date(again), started: started.expiresAt, afterStartAndPause: new Date(second) })
    expect(again).toBe(first)
    expect(started.expiresAt).toBeNull()
    expect(second).toBeGreaterThan(first + 20_000)
    await g().remove(id)
    // The key that made it answers with the one that went, never another.
    say('its key once it is deleted', (await g().create(spec)).state)
    expect(await c().list(labels)).toEqual([])
  }, 600_000)

  it('2h. the basics install on fresh machines, six at once, each as soon as it runs: whatever apt of its own it’s at', async () => {
    const one = async (n: number) => {
      const fresh = await g().running((await g().create({ name: `${PREFIX}${run}-apt-${n}`, size: 'small', labels, idleSeconds: 1800, key: `live-${run}-apt-${n}` })).id)
      const at = Date.now()
      // As the pipeline does: claimed, then the basics at once.
      await g().exec(fresh.id, scriptArgv('claim.sh', fresh.id))
      const held = (await g().exec(fresh.id, ['bash', '-c', 'pgrep -af "[a]pt-get|[u]nattended|[c]loud-init" || echo none'])).stdout.trim()
      const { id } = await g().run(fresh.id, scriptArgv('install-base.sh'), { timeoutSeconds: 1800 })
      let out = ''
      while (!ended((await g().command(fresh.id, id)).state)) {
        for await (const chunk of g().output(fresh.id, id, Buffer.byteLength(out))) out += Buffer.from(chunk).toString()
      }
      const c = await g().command(fresh.id, id)
      const said = { n, exit: c.exitCode, state: c.state, seconds: Math.round((Date.now() - at) / 1000), atWorkThen: held, waited: (out.match(/waiting for it/g) ?? []).length, locks: out.split('\n').filter((line) => /lock/i.test(line)).slice(0, 4) }
      say(`fresh ${n}`, said)
      if (c.exitCode !== 0) say(`fresh ${n}, its log’s end`, out.slice(-1500))
      await g().remove(fresh.id)
      return said
    }
    const all = await Promise.all([1, 2, 3, 4, 5, 6].map(one))
    expect(all.map((x) => x.exit)).toEqual([0, 0, 0, 0, 0, 0])
  }, 1_800_000)

  // 3. One Box left idle, its timer at 60 s.
  it('3. idle timer 60 s: an open ssh session with only keepalives; then one with traffic every 20 s', async () => {
    const idle = await g().running((await g().create({ name: `${PREFIX}${run}-idle`, size: 'small', labels, idleSeconds: 60, key: `live-${run}-idle` })).id)
    await pinHostKey(gateway!.host, gateway!.publicKey, knownHosts)
    // Connected first (a locked ssh agent refuses to sign): a session that never opened would read as one that idled.
    const ssh = async (command: string) => {
      const child = spawn('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${knownHosts}`,
        '-o', 'ServerAliveInterval=15', `${idle.id}@${gateway!.host}`, `echo connected; ${command}`], { stdio: ['ignore', 'pipe', 'pipe'] })
      let said = ''
      child.stderr.on('data', (chunk) => { said += chunk })
      await new Promise<void>((ok, no) => {
        child.stdout.once('data', () => ok())
        child.once('exit', () => no(new Error(`ssh to ${gateway!.host} didn't connect: ${said.trim()}`)))
      })
      return child
    }
    const watch = async (seconds: number) => {
      const states: string[] = []
      for (let i = 0; i < seconds / 10; i++) {
        await new Promise((r) => setTimeout(r, 10_000))
        states.push((await c().get(idle.id))?.state ?? 'gone')
      }
      return states
    }
    const quiet = await ssh('sleep 200')
    say('3a. keepalives only, state every 10 s for 150 s', (await watch(150)).join(' '))
    quiet.kill()
    await g().start(idle.id)
    const busy = await ssh('while sleep 20; do echo .; done')
    say('3b. a line every 20 s, state every 10 s for 150 s', (await watch(150)).join(' '))
    busy.kill()
    say('3c. after the session ended, state every 10 s for 100 s', (await watch(100)).join(' '))
    await g().remove(idle.id)
  }, 900_000)
})
