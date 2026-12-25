// box/github.sh and github.py in a home standing in for a VM's, here or on Linux: what a project brought stays and is
// used, run again it changes nothing twice, and a Superego there that can't ask is never asked. With home answering, over
// real links: github-vm.test.ts.
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { repositoryOf } from './github-app.ts'
import { githubHelper, scriptArgv, withoutCredentials } from './local.ts'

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
const setUp = (line = 'It may.', env = {}, repositories = ['acme/app']) => run(scriptArgv('github.sh', githubHelper(), line, 'It can’t.', 'dev/app', ...repositories), { env })
const config = async (key: string, where = ['--global']) => (await run(['git', ...(where[0] === '--global' ? [] : ['-C', where[0]!]), 'config', where[0] === '--global' ? '--global' : '--local', '--get-all', key])).out.trim().split('\n').filter(Boolean)
const fill = (path = 'acme/app.git', env = {}) => run(['git', 'credential', 'fill'], { input: `protocol=https\nhost=github.com\npath=${path}\n\n`, env })

/** A checkout there as box/checkout.sh makes one, of `origin` as this computer has it. */
async function checkout(dir: string, origin: string) {
  const made = await run(scriptArgv('checkout.sh', dir, withoutCredentials(origin), '', ''))
  if (made.code !== 0) throw new Error(made.err)
}
/** Where git goes for a checkout's origin. */
const goes = async (dir: string, url = 'origin') => (await run(['git', '-C', dir, 'ls-remote', '--get-url', url])).out.trim()

it('sets git and gh up once, however often it’s run, and changes only its own line for the agents', async () => {
  await put('.agents/AGENTS.md', 'be kind\n')
  await stub('gh', 'echo "gh $* token=${GH_TOKEN:-none}"; [[ $1 == auth ]] && exit 1; exit 0', SHIMS)
  expect((await setUp()).out).toBe('ready\n')
  expect((await setUp('It may, still.')).out).toBe('ready\n')
  expect(await text('.agents/AGENTS.md')).toBe('be kind\n\n<!-- superego-cloud: github -->\nIt may, still.\n<!-- /superego-cloud: github -->\n')
  expect(await config('credential.https://github.com.helper')).toHaveLength(1)
  expect(await config('url.https://github.com/.insteadOf')).toEqual([])
  expect(await config('push.autoSetupRemote')).toEqual([])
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
  await stub('gh', 'echo theirs')
  await checkout('dev/app', 'git@github.com:acme/app.git')
  await run(['git', 'config', '--global', 'push.autoSetupRemote', 'false'])
  await setUp()
  expect(await text('.local/bin/gh')).toContain('echo theirs')
  expect(await config('push.autoSetupRemote', ['dev/app'])).toEqual([])
  expect(await goes('dev/app')).toBe('https://github.com/acme/app.git')
  // O3: any ssh of theirs that could reach GitHub: git's settings or the checkout's own, a key, one in an agent, the environment.
  await stub('ssh-add', '[[ $1 == -l && -e $HOME/holds-a-key ]]', SHIMS)
  await put('holds-a-key', '')
  const theirs: [string, () => Promise<unknown>, () => Promise<unknown>, Record<string, string>?][] = [
    ['a key', () => put('.ssh/id_deploy', '-----BEGIN OPENSSH PRIVATE KEY-----\n'), () => rm(join(home, '.ssh'), { recursive: true })],
    ['its settings', () => put('.ssh/config', 'Host github.com\n  User git\n'), () => rm(join(home, '.ssh'), { recursive: true })],
    ['git’s', () => run(['git', 'config', '--global', 'core.sshCommand', 'ssh -i theirs']), () => run(['git', 'config', '--global', '--unset', 'core.sshCommand'])],
    ['the checkout’s', () => run(['git', '-C', 'dev/app', 'config', 'core.sshCommand', 'ssh -i theirs']), () => run(['git', '-C', 'dev/app', 'config', '--unset', 'core.sshCommand'])],
    ['GIT_SSH_COMMAND', async () => {}, async () => {}, { GIT_SSH_COMMAND: 'ssh -i theirs' }],
    ['GIT_SSH', async () => {}, async () => {}, { GIT_SSH: 'theirs' }],
    ['an agent’s', async () => {}, async () => {}, { SSH_AUTH_SOCK: join(home, 'agent.sock') }],
  ]
  for (const [what, bring, take, env] of theirs) {
    await bring()
    await setUp('x', env)
    expect(await goes('dev/app'), what).toBe('git@github.com:acme/app.git')
    await take()
  }
  // An agent with nothing in it is no ssh of theirs.
  await rm(join(home, 'holds-a-key'))
  await setUp('x', { SSH_AUTH_SOCK: join(home, 'agent.sock') })
  expect(await goes('dev/app')).toBe('https://github.com/acme/app.git')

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

it('A1: every address this computer takes for a repository on github.com goes over HTTPS there, from its checkout', async () => {
  for (const [i, origin] of [
    'https://github.com/acme/app.git', 'https://me:secret@github.com/acme/app', 'git@github.com:acme/app.git', 'git@github.com:acme/app', 'ssh://git@github.com/acme/app.git',
    'ssh://git@github.com:22/acme/app.git', 'ssh://git@ssh.github.com:443/acme/app.git', 'org-7@github.com:acme/app.git', 'ssh://git:secret@github.com/acme/app.git',
  ].entries()) {
    expect(repositoryOf(origin) ?? repositoryOf(withoutCredentials(origin)), origin).toBe('acme/app')
    await rm(join(home, 'dev'), { recursive: true, force: true })
    await checkout('dev/app', origin)
    await setUp(`line ${i}`)
    expect(await goes('dev/app'), origin).toMatch(/^https:\/\/github\.com\/acme\/app(\.git)?$/)
    expect(await text('dev/app/.git/config'), origin).not.toContain('secret')
  }
})

it('A4, O3: with nothing switched on, git and gh are as they’d be without it; on, only its own checkouts are changed; off again, nothing’s left', async () => {
  await stub('gh', '[[ $1 == auth ]] && exit 1; echo real', SHIMS)
  await checkout('dev/app', 'git@github.com:acme/app.git')
  await checkout('dev/other', 'git@github.com:acme/other.git')
  await checkout('dev/forge', 'git@forge.example:acme/app.git')
  await run(['git', 'config', '--global', 'user.name', 'Mikkel'])
  const files = () => Promise.all(['.gitconfig', 'dev/app/.git/config', 'dev/other/.git/config', 'dev/forge/.git/config'].map(text))
  // Settings, whatever empty headings git leaves.
  const settings = async () => (await files()).map((f) => f.split('\n').filter((l) => l.trim() && !(l.startsWith('[') && !/user|remote|core|receive/.test(l))))
  const before = await files()
  expect((await setUp('Off.', {}, [])).out).toBe('off\n')
  expect(await files()).toEqual(before)
  await expect(text('.local/bin/gh')).rejects.toThrow()
  await expect(text('.superego-cloud/github')).rejects.toThrow()
  expect(await text('.agents/AGENTS.md')).toContain('\nOff.\n')

  expect((await setUp()).out).toBe('ready\n')
  expect((await files()).slice(2)).toEqual(before.slice(2))
  expect(await config('push.autoSetupRemote')).toEqual([])
  expect(await config('push.autoSetupRemote', ['dev/app'])).toEqual(['true'])
  expect(await goes('dev/app')).toBe('https://github.com/acme/app.git')
  expect(await goes('dev/other')).toBe('git@github.com:acme/other.git')
  // Another's, given to it too, has its own.
  expect((await setUp('Both.', {}, ['acme/app', 'Acme/Other'])).out).toBe('ready\n')
  expect(await goes('dev/other')).toBe('https://github.com/acme/other.git')
  expect(await text('.local/bin/gh')).toContain('superego-cloud/github')

  // What's theirs since stays, as what this set goes.
  await run(['git', 'config', '--global', 'pull.rebase', 'true'])
  expect((await setUp('Off.', {}, [])).out).toBe('off\n')
  expect((await settings())[0]).toEqual([...(before[0]!.split('\n').filter((l) => l.trim())), '\trebase = true'])
  expect((await settings()).slice(1)).toEqual(before.slice(1).map((f) => f.split('\n').filter((l) => l.trim())))
  await expect(text('.local/bin/gh')).rejects.toThrow()
  await expect(text('.superego-cloud/github')).rejects.toThrow()
})

it('O6: an alias that’s a shell command isn’t given the token; one of gh’s own commands is', async () => {
  await stub('gh', 'case "$1 $2" in "auth token") exit 1 ;; "alias list") printf \'co: pr checkout\\nleak: "!env"\\nplain: !echo\\n\' ;; *) echo "ran $* ${GH_TOKEN:-none}" ;; esac', SHIMS)
  await setUp()
  for (const alias of ['leak', 'plain']) expect(await run(['gh', alias])).toEqual({ code: 4, out: '', err: `Superego: Gh ${alias} is an alias for a shell command, which isn't given the token: run what it does yourself.\n` })
  expect((await run(['gh', 'co', '12'])).out).toBe('ran co 12 ghs_one.two\n')
  expect((await run(['gh', 'pr', 'list'])).out).toBe('ran pr list ghs_one.two\n')
  await expect(text('asked')).resolves.not.toContain('leak')
})
