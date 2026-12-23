// Which Superego a machine gets: the newest release by default, fetched here; the user's checkout only when asked for.
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { git as realGit, superegoFromCheckout, superegoRelease } from './local.ts'
import { KEY } from './shared.ts'
import { git, repo, world } from './test-world.ts'

const made: string[] = []
afterEach(async () => { for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true }) })
const commit = async (dir: string, words: string, tag?: string) => {
  await git(dir, 'commit', '-q', '--allow-empty', '-m', words)
  if (tag) await git(dir, 'tag', tag)
  return (await git(dir, 'rev-parse', 'HEAD')).stdout.trim()
}
async function upstream() {
  const url = await repo({ 'README.md': 'superego' })
  const store = await mkdtemp(join(tmpdir(), 'cm-store-'))
  made.push(url, store)
  return { url, kept: join(store, 'deep', 'superego.git') }
}

it('takes the newest release by version, not main, a preview or the last tag made; a newer one once there is one', async () => {
  const { url, kept } = await upstream()
  const ten = await commit(url, 'ten', 'v0.10.0')
  await commit(url, 'nine', 'v0.9.0')
  await commit(url, 'preview', 'v0.11.0-beta.1')
  await commit(url, 'main goes on')
  expect(await superegoRelease(realGit, kept, url)).toEqual({ dir: kept, commit: ten, name: 'v0.10.0' })
  const eleven = await commit(url, 'eleven', 'v0.11.0')
  expect(await superegoRelease(realGit, kept, url)).toEqual({ dir: kept, commit: eleven, name: 'v0.11.0' })
})

it('uses the release it has when it can’t look for a newer one, saying so; with none yet, fails and leaves no half clone', async () => {
  const { url, kept } = await upstream()
  await expect(superegoRelease(realGit, kept, `${url}-gone`)).rejects.toThrow('git clone failed')
  const one = await commit(url, 'one', 'v0.1.0')
  expect((await superegoRelease(realGit, kept, url)).commit).toBe(one)
  await rename(url, `${url}-away`)
  made.push(`${url}-away`)
  const again = await superegoRelease(realGit, kept, url)
  expect(again).toMatchObject({ commit: one, name: 'v0.1.0' })
  expect(again.warning).toContain('couldn’t look for a newer release'.replace('’', "'"))
})

it('from source: the checkout’s main, whatever branch it’s on', async () => {
  const { url } = await upstream()
  const main = await commit(url, 'on main', 'v0.1.0')
  await git(url, 'checkout', '-q', '-b', 'feature')
  await commit(url, 'on a branch')
  expect(await superegoFromCheckout(realGit, url)).toEqual({ dir: url, commit: main, name: `${main.slice(0, 7)} from source` })
})

it('makes a machine with the newest release unless Superego from source is on, and says which on its step', async () => {
  const w = await world({ release: true })
  const released = await commit(w.superegoRepo, 'released', 'v0.21.0')
  const main = await commit(w.superegoRepo, 'main goes on')
  const installed = async (id: string) => (await readFile(join(w.box(id).home, 'superego.installed'), 'utf8')).trim()
  const first = await w.create()
  const m = await w.until(first.id, (x) => x.shown === 'awake', 'awake', 20_000)
  expect(await installed(first.id)).toBe(released)
  expect(m.steps.find((s) => s.step === 'superego')?.note).toBe('v0.21.0')
  // From source: another commit, so not the release's template.
  await w.daemon.dispatch('settings.set', { key: KEY.fromSource, value: true })
  const second = await w.create()
  const n = await w.until(second.id, (x) => x.shown === 'awake', 'awake', 20_000)
  expect(await installed(second.id)).toBe(main)
  expect(n.steps.find((s) => s.step === 'superego')?.note).toBe(`${main.slice(0, 7)} from source`)
}, 60_000)
