// What runs on the user's own computer: git, reading their checkouts and pushing commits to a Box over their own ssh
// (their registered key; the provider's API key never goes near it). Nothing here runs a project's code.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawnGroup } from 'superego'

export type Git = {
  /** `args` run in `cwd`: stdout, or a throw with what git said. */
  run(cwd: string, args: string[], options?: { timeoutMs?: number }): Promise<string>
}

/** Plain git, each run a process group stopped at its deadline (an ssh that never answers). */
export const git: Git = {
  run(cwd, args, options = {}) {
    return new Promise((resolve, reject) => {
      const group = spawnGroup('git', args, {
        cwd, stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env, GIT_TERMINAL_PROMPT: '0',
          // The user's key, never a prompt; the gateway's key taken on first contact, as the trial did.
          GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=30 -o ServerAliveInterval=15',
        },
      })
      let out = '', err = ''
      group.child.stdout?.on('data', (d) => { out += d })
      group.child.stderr?.on('data', (d) => { err += d })
      // Its output read to the end, as well as the group gone.
      const closed = new Promise<void>((done) => group.child.on('close', () => done()))
      const timer = setTimeout(() => { void group.stop() }, options.timeoutMs ?? 10 * 60_000)
      void Promise.all([group.exited, closed]).then(([{ code, stopped }]) => {
        clearTimeout(timer)
        if (code === 0 && !stopped) resolve(out.trim())
        else reject(new Error(`git ${args[0]} failed${stopped ? ' (timed out)' : ''}: ${(err || out).trim().split('\n').slice(-4).join(' ')}`))
      })
    })
  },
}

/** A checkout's branch and commit, as it is now. */
export async function headOf(g: Git, dir: string) {
  const commit = await g.run(dir, ['rev-parse', 'HEAD'])
  const branch = await g.run(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => 'main')
  return { commit, branch }
}

/** `.agents/setup` at a commit, hashed (what a project template is keyed by), or null when there's none. */
export async function setupHashAt(g: Git, dir: string, commit: string): Promise<string | null> {
  const text = await g.run(dir, ['show', `${commit}:.agents/setup`]).catch(() => null)
  return text === null ? null : createHash('sha256').update(text).digest('hex').slice(0, 16)
}

export async function originOf(g: Git, dir: string) {
  return g.run(dir, ['remote', 'get-url', 'origin']).catch(() => '')
}

export async function identityOf(g: Git, dir: string) {
  const [name, email] = await Promise.all([g.run(dir, ['config', 'user.name']).catch(() => ''), g.run(dir, ['config', 'user.email']).catch(() => '')])
  return { name, email }
}

/** `commit` to `branch` of the checkout at `url` (a Box's, over ssh), forced: the checkout there is the Box's copy. */
export async function push(g: Git, dir: string, url: string, commit: string, branch: string) {
  await g.run(dir, ['push', '--quiet', '--force', url, `${commit}:refs/heads/${branch}`])
}

/** The Box-side scripts (box/), as sent: guarded runners with guard.sh before them. */
const read = (name: string) => readFileSync(new URL(`./box/${name}`, import.meta.url), 'utf8')
const GUARDED = new Set(['setup.sh', 'resume.sh'])
export function scriptArgv(name: string, ...args: string[]): string[] {
  const text = GUARDED.has(name) ? `${read('guard.sh')}\n${read(name)}` : read(name)
  return ['bash', '-c', text, name, ...args]
}
