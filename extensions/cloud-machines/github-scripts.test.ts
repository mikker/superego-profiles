// box/github.sh and github.py in a home standing in for a VM's, here or on Linux: what a project brought stays and is
// used, run again it changes nothing twice, and a Superego there that can't ask is never asked. With home answering, over
// real links: github-vm.test.ts.
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { githubHelper, scriptArgv } from './local.ts'

/** Where what isn't this extension's is found there, after its own (mise's shims). */
const SHIMS = '.local/share/mise/shims'
let home: string
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'cm-gh-box-')))
  await stub('superego', '[[ $* == *--help* ]] && { echo "superego ask-home <question>"; exit; }\necho "$*" >> "$HOME/asked"; cat >> "$HOME/asked"; echo >> "$HOME/asked"\n[[ -e $HOME/refuses ]] && { echo "(node:1) Warning: something else" >&2; echo "superego: Off for App: turn it on." >&2; echo "On your computer." >&2; exit 1; }\necho \'{"token":"ghs_one.two","expires":4102444800,"repository":"acme/app"}\'')
})
afterEach(async () => { await rm(home, { recursive: true, force: true }) })

async function put(path: string, text: string, mode?: number) { await mkdir(join(home, path, '..'), { recursive: true }); await writeFile(join(home, path), text, mode ? { mode } : {}) }
const stub = (name: string, text: string, at = '.local/bin') => put(`${at}/${name}`, `#!/usr/bin/env bash\n${text}\n`, 0o755)
const text = (path: string) => readFile(join(home, path), 'utf8')
function run(argv: string[], { env = {}, input = '' }: { env?: Record<string, string>; input?: string } = {}) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(argv[0]!, argv.slice(1), { cwd: home, env: { HOME: home, PATH: `${home}/.local/bin:${home}/${SHIMS}:/usr/bin:/bin`, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', ...env } })
    let out = '', err = ''
    child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { err += d })
    child.on('close', (code) => resolve({ code, out, err }))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}
const setUp = (line = 'It may.', env = {}) => run(scriptArgv('github.sh', githubHelper(), line, 'It can’t.'), { env })
const config = async (key: string) => (await run(['git', 'config', '--global', '--get-all', key])).out.trim().split('\n').filter(Boolean)
const fill = (path = 'acme/app.git', env = {}) => run(['git', 'credential', 'fill'], { input: `protocol=https\nhost=github.com\npath=${path}\n\n`, env })

it('sets git and gh up once, however often it’s run, and changes only its own line for the agents', async () => {
  await put('.agents/AGENTS.md', 'be kind\n')
  await stub('gh', 'echo "gh $* token=${GH_TOKEN:-none}"; [[ $1 == auth ]] && exit 1; exit 0', SHIMS)
  expect((await setUp()).out).toBe('ready\n')
  expect((await setUp('It may, still.')).out).toBe('ready\n')
  expect(await text('.agents/AGENTS.md')).toBe('be kind\n\n<!-- superego-cloud: github -->\nIt may, still.\n<!-- /superego-cloud: github -->\n')
  expect(await config('credential.https://github.com.helper')).toHaveLength(1)
  expect(await config('url.https://github.com/.insteadOf')).toEqual(['git@github.com:', 'ssh://git@github.com/'])
  expect(await config('push.autoSetupRemote')).toEqual(['true'])
  const got = await fill()
  expect(got.out).toContain('username=x-access-token\npassword=ghs_one.two\n')
  expect(await text('asked')).toBe('ask-home cloud-machines.github -\n{"repository": "acme/app"}\n')
  // Another host is none of its business, and nothing's asked to keep one.
  const elsewhere = await run(['git', 'credential', 'fill'], { input: 'protocol=https\nhost=gitlab.com\n\n' })
  expect(elsewhere.out).not.toContain('ghs_one')
  await run(['git', 'credential', 'approve'], { input: got.out })
  expect((await text('asked')).split('\n').filter((line) => line.startsWith('ask-home'))).toHaveLength(1)
  // gh: the token for that command, and for the repository said, or the checkout's.
  expect((await run(['gh', 'pr', 'list', '-R', 'acme/app'])).out).toBe('gh pr list -R acme/app token=ghs_one.two\n')
  expect((await text('asked')).trim().split('\n').at(-1)).toBe('{"repository": "acme/app"}')
  expect((await run(['gh', 'pr', 'list'])).out).toContain('token=ghs_one.two')
  expect((await text('asked')).trim().split('\n').at(-1)).toBe('{}')
  expect((await run(['gh', '--version'])).out).toBe('gh --version token=none\n')
})

it('says home’s refusal in a line, and ends there', async () => {
  await stub('gh', '[[ $1 == auth ]] && exit 1; echo ran', SHIMS)
  await setUp()
  await put('refuses', '')
  const got = await fill()
  expect(got.code).not.toBe(0)
  expect(got.err.split('\n')[0]).toBe('Superego: Off for App: turn it on. On your computer.')
  expect(await run(['gh', 'pr', 'list'])).toEqual({ code: 4, out: '', err: 'Superego: Off for App: turn it on. On your computer.\n' })
})

it('leaves what a project or its environment brought, which is what’s used', async () => {
  // Its own gh, ssh key, and way of pushing.
  await stub('gh', 'echo theirs')
  await put('.ssh/id_deploy', '-----BEGIN OPENSSH PRIVATE KEY-----\n')
  await run(['git', 'config', '--global', 'push.autoSetupRemote', 'false'])
  await setUp()
  expect(await text('.local/bin/gh')).toContain('echo theirs')
  expect(await config('url.https://github.com/.insteadOf')).toEqual([])
  expect(await config('push.autoSetupRemote')).toEqual(['false'])
  // Gone again, ssh addresses go over HTTPS; not with an ssh of theirs in git's settings, or the environment.
  await rm(join(home, '.ssh'), { recursive: true })
  await setUp()
  expect(await config('url.https://github.com/.insteadOf')).toHaveLength(2)
  await setUp('x', { GIT_SSH_COMMAND: 'ssh -i theirs' })
  expect(await config('url.https://github.com/.insteadOf')).toEqual([])

  // Its credential helper, for every host, or for github.com: asked first or last, it answers, without the path it isn't used to.
  await stub('theirs', 'cat > "$HOME/told"; [[ $1 == get ]] && printf "username=me\\npassword=mine\\n"', SHIMS)
  for (const key of ['credential.helper', 'credential.https://github.com.helper']) {
    await run(['git', 'config', '--global', '--add', key, '!theirs'])
    expect((await fill()).out, key).toContain('password=mine')
    await run(['git', 'config', '--global', '--unset-all', key, '^!theirs$'])
  }
  // One that has none: git's told to stop, never given Superego's, which that one would be told to keep.
  await stub('theirs', 'echo "$1" >> "$HOME/told2"; cat > /dev/null', SHIMS)
  await run(['git', 'config', '--global', 'credential.helper', '!theirs'])
  const none = await fill()
  expect(none.code).not.toBe(0)
  expect(none.err).toContain('Superego: Git has another credential helper here')
  expect(none.out).not.toContain('ghs_one')
  // One for another host alone isn't in the way; nor one put away by an empty one after it.
  await run(['git', 'config', '--global', '--unset-all', 'credential.helper'])
  await run(['git', 'config', '--global', 'credential.https://gitlab.com.helper', '!theirs'])
  expect((await fill()).out).toContain('ghs_one.two')
  await expect(text('asked')).resolves.toContain('acme/app')
})

it('a token in the environment, or a gh that’s signed in, is what gh uses', async () => {
  await stub('gh', '[[ "$1 $2" == "auth token" ]] && { [[ -e $HOME/signed-in ]]; exit; }; echo "token=${GH_TOKEN:-none} ${GITHUB_TOKEN:-none}"', SHIMS)
  await setUp()
  expect((await run(['gh', 'pr', 'list'], { env: { GH_TOKEN: 'theirs' } })).out).toBe('token=theirs none\n')
  expect((await run(['gh', 'pr', 'list'], { env: { GITHUB_TOKEN: 'theirs' } })).out).toBe('token=none theirs\n')
  await put('signed-in', '')
  expect((await run(['gh', 'pr', 'list'])).out).toBe('token=none none\n')
  await expect(text('asked')).rejects.toThrow()
})

it('never asks with a Superego that can’t yet, and says so; and says when there’s no gh', async () => {
  await stub('superego', 'echo "$*" >> "$HOME/asked"; echo "superego [dir]"')
  const { out } = await run(['bash', '-c', 'command -v gh || true'])
  expect((await setUp()).out).toBe(out ? 'old\n' : 'old\nno-gh\n')
  expect(await text('.agents/AGENTS.md')).toContain('\nIt can’t.\n')
  const got = await fill()
  expect(got.code).not.toBe(0)
  expect(got.err).toContain('Superego: GitHub access needs a newer Superego on this VM')
  expect(await text('asked')).toBe('--help\n')
})
