// What runs on the user's own computer: git, reading their checkouts and pushing commits to a Box over their own ssh
// (their registered key; the provider's API key never goes near it). Nothing here runs a project's code.
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { appendFile, mkdir, readFile, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnGroup } from 'superego'

export type Git = {
  /** `args` run in `cwd`: stdout, or a throw with what git said. */
  run(cwd: string, args: string[], options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<string>
}

/** Plain git, each run a process group stopped at its deadline (an ssh that never answers). */
export const git: Git = {
  run(cwd, args, options = {}) {
    return new Promise((resolve, reject) => {
      // Else it's git itself that's said to be missing.
      if (!existsSync(cwd)) return reject(new Error(`the folder ${cwd} isn't there any more`))
      if (options.signal?.aborted) return reject(options.signal.reason as Error)
      const group = spawnGroup('git', args, {
        cwd, stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env, GIT_TERMINAL_PROMPT: '0',
          // The user's key, never a prompt; the gateway's key pinned before (pinHostKey), never taken on trust. Nothing of
          // this computer's forwarded there (their ssh agent, X11, tickets, ports), whatever their ssh config says, nor by a
          // connection of theirs that's up already.
          GIT_SSH_COMMAND: 'ssh -a -x -k -o ClearAllForwardings=yes -o Tunnel=no -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=30 -o ServerAliveInterval=15',
        },
      })
      let out = '', err = ''
      group.child.stdout?.on('data', (d) => { out += d })
      group.child.stderr?.on('data', (d) => { err += d })
      // Its output read to the end, as well as the group gone.
      const closed = new Promise<void>((done) => group.child.on('close', () => done()))
      const stop = () => { void group.stop() }
      const timer = setTimeout(stop, options.timeoutMs ?? 10 * 60_000)
      options.signal?.addEventListener('abort', stop, { once: true })
      void Promise.all([group.exited, closed]).then(([{ code, stopped }]) => {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', stop)
        if (code === 0 && !stopped) resolve(out.trim())
        else reject(new Error(`git ${args[0]} failed${stopped ? ' (timed out)' : ''}: ${(err || out).trim().split('\n').filter((line) => !line.startsWith('remote:')).slice(-4).join(' ')}`))
      })
    })
  },
}

/** A checkout's branch and commit, as it is now. */
export async function headOf(g: Git, dir: string) {
  const commit = await g.run(dir, ['rev-parse', 'HEAD'])
  const branch = await g.run(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => undefined)
  return { commit, branch }
}

/** `.agents/setup` at a commit, hashed (what a project template is keyed by), or null when there's none. */
export async function setupHashAt(g: Git, dir: string, commit: string): Promise<string | null> {
  const text = await g.run(dir, ['show', `${commit}:.agents/setup`]).catch(() => null)
  return text === null ? null : createHash('sha256').update(text).digest('hex').slice(0, 16)
}

/** Where a checkout's from, without any credentials in it (a token in an https URL, a password in any): it goes into a Box's commands. An ssh address keeps its user, which is part of it. */
export async function originOf(g: Git, dir: string) {
  return withoutCredentials(await g.run(dir, ['remote', 'get-url', 'origin']).catch(() => ''))
}
export function withoutCredentials(url: string) {
  return url.replace(/^(https?:\/\/)[^/@]*@/i, '$1').replace(/^([a-z][a-z0-9+.-]*:\/\/[^/:@]*):[^/@]*@/i, '$1@')
}

export async function identityOf(g: Git, dir: string) {
  const [name, email] = await Promise.all([g.run(dir, ['config', 'user.name']).catch(() => ''), g.run(dir, ['config', 'user.email']).catch(() => '')])
  return { name, email }
}

/** What a Box's Superego is pushed from: a repository on this computer, the commit there, and its name for people. */
export type SuperegoSource = { dir: string; commit: string; name: string; warning?: string }

/** Superego from the user's own checkout: its main (else what's checked out). */
export async function superegoFromCheckout(g: Git, dir: string): Promise<SuperegoSource> {
  const commit = await g.run(dir, ['rev-parse', 'refs/heads/main']).catch(() => g.run(dir, ['rev-parse', 'HEAD']))
  return { dir, commit, name: `${commit.slice(0, 7)} from source` }
}

/**
 * Superego's newest release, from a bare clone of its repository kept at `dir` (made the first time, its tags fetched
 * after), with the user's own git sign-in to GitHub. One that can't be fetched again is used as it is, said in `warning`.
 */
export async function superegoRelease(g: Git, dir: string, url: string): Promise<SuperegoSource> {
  let warning: string | undefined
  if (await g.run(dir, ['rev-parse', '--git-dir']).then(() => true, () => false)) {
    await g.run(dir, ['fetch', '--quiet', '--force', 'origin', '+refs/tags/v*:refs/tags/v*']).catch((error: Error) => {
      warning = `couldn't look for a newer release: ${error.message}`
    })
  } else {
    // Beside it first, then in its place: a clone cut off half way is never taken for one.
    await mkdir(dirname(dir), { recursive: true })
    const partial = `${dir}.${process.pid}.partial`
    try {
      await rm(partial, { recursive: true, force: true })
      await g.run(dirname(dir), ['clone', '--quiet', '--bare', url, partial])
      await rename(partial, dir)
    } finally {
      await rm(partial, { recursive: true, force: true })
    }
  }
  const here = await releaseHere(g, dir).catch(() => { throw new Error(`no release in ${withoutCredentials(url)}`) })
  return { ...here, ...(warning ? { warning } : {}) }
}

/** The newest release in the clone at `dir`, as it was last fetched. */
export async function releaseHere(g: Git, dir: string): Promise<SuperegoSource> {
  const tags = (await g.run(dir, ['tag', '--list', 'v*', '--sort=-v:refname'])).split('\n')
  const tag = tags.find((name) => /^v\d+\.\d+\.\d+$/.test(name))
  if (!tag) throw new Error(`no release in ${dir}`)
  return { dir, commit: await g.run(dir, ['rev-parse', `${tag}^{commit}`]), name: tag }
}

/** `commit` to `ref` of the checkout at `url` (a Box's, over ssh), forced: the checkout there is the Box's copy. */
export async function push(g: Git, dir: string, url: string, commit: string, ref: string) {
  // Not the repository's own pre-push hooks: this copies a commit to a Box, it publishes nothing.
  await g.run(dir, ['push', '--quiet', '--force', '--no-verify', url, `${commit}:${ref}`])
}

/**
 * `host`'s ssh key in `file` (the user's known_hosts), before anything connects: added when there's none for it;
 * the same one there already, nothing; a different one, refused and said, never replaced.
 */
export async function pinHostKey(host: string, publicKey: string, file = join(homedir(), '.ssh', 'known_hosts')) {
  const [type, key] = publicKey.trim().split(/\s+/)
  if (!type || !key) throw new Error(`${host}'s ssh host key isn't one: ${publicKey.slice(0, 40)}`)
  const text = await readFile(file, 'utf8').catch(() => '')
  const theirs = await new Promise<string>((resolve) => {
    execFile('ssh-keygen', ['-F', host, '-f', file], (_error, stdout) => resolve(stdout ?? ''))
  })
  const entries = theirs.split('\n').filter((line) => line && !line.startsWith('#')).map((line) => line.split(/\s+/).slice(1, 3))
  if (entries.some(([t, k]) => t === type && k === key)) return
  if (entries.length) {
    throw new Error(`${file} has a different key for ${host} than Cubicle gives (${type} ${key.slice(0, 16)}…): left as it is. Remove that line if you trust Cubicle's, then Retry`)
  }
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await appendFile(file, `${text && !text.endsWith('\n') ? '\n' : ''}${host} ${type} ${key}\n`, { mode: 0o600 })
}

/** The Box-side scripts (box/), as sent: guarded runners with guard.sh before them. */
const read = (name: string) => readFileSync(new URL(`./box/${name}`, import.meta.url), 'utf8')
const GUARDED = new Set(['setup.sh', 'resume.sh', 'revive.sh'])
/** Those that install with apt-get: apt.sh before them. */
const INSTALLS = new Set(['install-base.sh', 'install-gh.sh'])
export function scriptArgv(name: string, ...args: string[]): string[] {
  if (name.endsWith('.py')) return ['python3', '-c', `${read('repo.py')}\n${name === 'still.py' ? `${read('running.py')}\n` : ''}${read(name)}`, ...args]
  if (name === 'quiet.sh') return ['bash', '-c', `${read('guard.sh')}\n${read(name)}exec python3 - << 'QUIET'\n${read('running.py')}\n${read('quiet.py')}QUIET\n`, name, ...args]
  const text = GUARDED.has(name) ? `${read('guard.sh')}\n${read(name)}` : INSTALLS.has(name) ? `${read('apt.sh')}\n${read(name)}` : read(name)
  return ['bash', '-c', text, name, ...args]
}
/** What git and gh there ask this computer with (box/github.py), as github.sh puts it in place. */
export const githubHelper = () => read('github.py')
