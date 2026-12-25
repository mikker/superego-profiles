// A stand-in for GitHub, as far as cloud VMs use it: a GitHub App made from a manifest (`confirm` is the user in their
// browser), in their own account or an organization that lets them, where it's installed, installation tokens with their repositories and permissions, revoking them; the few
// calls gh makes; and git over HTTPS, a push taken only with a token that may write that repository. Every request it got
// is kept, without what signed it in.
//
// `https`: github.com itself, for a real git: a proxy (`git config http.proxy`) that leads github.com to a TLS server here.
// `socket`: api.github.com for a real gh (its `http_unix_socket`). Neither ever reaches the real one.
import { execFile, spawn } from 'node:child_process'
import { createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createTls } from 'node:https'
import { connect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const sh = promisify(execFile)

type FakeApp = { id: number; slug: string; clientId: string; name: string; owner: string; type: 'User' | 'Organization'; key: string; manifest: any; deleted?: boolean }
export type FakeToken = { token: string; app: number; repositories: string[]; permissions: Record<string, string>; expiresAt: number; revoked?: boolean }
export type FakePull = { number: number; repository: string; title: string; body: string; head: string; base: string; by: string; comments: string[] }

export type FakeGitHub = Awaited<ReturnType<typeof fakeGitHub>>

export async function fakeGitHub({ login = 'acme', repositories = ['acme/app', 'acme/other', 'acme/secret', 'globex/app', 'globex/other'], accounts = { globex: 'owner', initech: 'member', mallory: 'person' } }: {
  /** Who's signed in in the browser. */
  login?: string
  repositories?: string[]
  /** The other accounts there are: an organization the user owns, or is only a member of; someone else. */
  accounts?: Record<string, 'owner' | 'member' | 'person'>
} = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'fake-github-')))
  const apps: FakeApp[] = []
  const codes = new Map<string, FakeApp>()
  const tokens = new Map<string, FakeToken>()
  const pulls: FakePull[] = []
  const pages = new Map<string, string>()
  const seen: { method: string; path: string; body?: unknown }[] = []
  /** Each account's one installation, of the App it owns: on which repositories (`all`: every one of its owner's). */
  const installations = new Map<string, { id: number; repositories: string[]; all?: boolean; suspended?: boolean }>()
  const ownerOf = (repository: string) => repository.split('/')[0]!.toLowerCase()
  /** `down`: nothing answers. `life`: how long a token is good for, in ms. `hold`: a token is made once it resolves. */
  const state: { down: boolean; life: number; hold?: Promise<void>; revokeFails?: boolean; widen?: boolean; /** The App ends up another account's than the one it was asked for in. */ makesIn?: string; /** Listing an installation's repositories is refused so; an App's sign-in is. */ listing?: number; signIn?: number } = { down: false, life: 3600_000 }
  for (const name of repositories) {
    const dir = join(root, 'git', `${name}.git`)
    await mkdir(dir, { recursive: true })
    await sh('git', ['init', '-q', '--bare', '-b', 'main', dir])
    await sh('git', ['-C', dir, 'config', 'http.receivepack', 'true'])
  }
  const has = (repository: string) => { const its = installations.get(ownerOf(repository)); return Boolean(its && (its.all || its.repositories.some((r) => r.toLowerCase() === repository.toLowerCase()))) }
  const on = (repository: string) => has(repository) && !installations.get(ownerOf(repository))!.suspended && apps.some((a) => !a.deleted && a.owner === ownerOf(repository))

  const json = (res: ServerResponse, status: number, body?: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? undefined : JSON.stringify(body)) }
  const bearer = (req: IncomingMessage) => /^(?:bearer|token) (.+)$/i.exec(req.headers.authorization ?? '')?.[1]
  /** The App a JWT signs in, checked as GitHub does. */
  function appOf(req: IncomingMessage): FakeApp | undefined {
    const [head, body, signature] = (bearer(req) ?? '').split('.')
    if (!head || !body || !signature) return undefined
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as { iat: number; exp: number; iss: string }
    const app = apps.find((a) => (a.clientId === claims.iss || String(a.id) === claims.iss))
    const now = Date.now() / 1000
    if (!app || claims.iat > now || claims.exp < now || claims.exp > now + 600) return undefined
    return verify('RSA-SHA256', Buffer.from(`${head}.${body}`), createPublicKey(app.key), Buffer.from(signature, 'base64url')) ? app : undefined
  }
  /** A token that's good for `repository`, with `permission` at `level`; how it's said on the way in is its own. */
  function good(token: string | undefined, repository?: string, permission?: string, level?: string) {
    const its = token ? tokens.get(token) : undefined
    if (!its || its.revoked || its.expiresAt < Date.now() || apps.find((a) => a.id === its.app)?.deleted) return undefined
    if (repository && (!its.repositories.some((r) => r.toLowerCase() === repository.toLowerCase()) || !on(repository))) return undefined
    if (permission && its.permissions[permission] !== level && its.permissions[permission] !== 'write') return undefined
    return its
  }
  const read = async (req: IncomingMessage) => { const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer); return Buffer.concat(chunks) }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x')
    if (state.down) return req.socket.destroy()
    const raw = await read(req)
    const form = req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')
    const body = raw.length ? form ? Object.fromEntries(new URLSearchParams(raw.toString())) : JSON.parse(raw.toString()) : undefined
    seen.push({ method: req.method ?? 'GET', path: url.pathname, ...(body ? { body } : {}) })
    const parts = url.pathname.split('/').filter(Boolean)
    const route = `${req.method} ${url.pathname}`

    // github.com: the page a manifest is posted to, where the user confirms it.
    const organization = parts[0] === 'organizations' && parts.slice(2).join('/') === 'settings/apps/new' ? parts[1]!.toLowerCase() : undefined
    if (route === 'POST /settings/apps/new' || (organization && req.method === 'POST')) {
      // As GitHub says it to one who may not.
      if (organization && accounts[organization] !== 'owner') { res.writeHead(404); return res.end('Page not found') }
      const manifest = JSON.parse((body as { manifest: string }).manifest)
      const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } })
      const id = 4000 + apps.length + codes.size
      const app: FakeApp = { id, slug: manifest.name, clientId: `Iv23li${id}`, name: manifest.name, owner: state.makesIn ?? organization ?? login, type: organization ? 'Organization' : 'User', key: privateKey, manifest }
      const code = randomBytes(20).toString('hex')
      codes.set(code, app)
      res.writeHead(302, { location: `${manifest.redirect_url}?code=${code}&state=${encodeURIComponent(url.searchParams.get('state') ?? '')}` })
      return res.end()
    }
    // api.github.com
    if (parts[0] === 'app-manifests' && parts[2] === 'conversions') {
      const app = codes.get(parts[1]!)
      if (!app) return json(res, 404, { message: 'Not Found' })
      codes.delete(parts[1]!)
      apps.push(app)
      return json(res, 201, { id: app.id, slug: app.slug, client_id: app.clientId, name: app.name, owner: { login: app.owner, type: app.type }, pem: app.key, webhook_secret: null, client_secret: 'a-client-secret', html_url: `https://github.com/apps/${app.slug}`, permissions: app.manifest.default_permissions, events: [] })
    }
    if (parts[0] === 'users' && parts.length === 2) {
      const name = parts[1]!.toLowerCase()
      const kind = name === login ? 'person' : accounts[name]
      return kind ? json(res, 200, { login: name, type: kind === 'person' ? 'User' : 'Organization' }) : json(res, 404, { message: 'Not Found' })
    }
    if (parts[0] === 'app' || (parts[0] === 'repos' && parts[3] === 'installation')) {
      if (state.signIn) return json(res, state.signIn, { message: 'No' })
      const app = appOf(req)
      if (!app) return json(res, 401, { message: 'A JSON web token could not be decoded' })
      if (app.deleted) return json(res, 404, { message: 'Integration not found' })
      // A private App knows its owner's repositories alone.
      const installation = installations.get(app.owner)
      const its = installation && { id: installation.id, account: { login: app.owner }, repository_selection: installation.all ? 'all' : 'selected', suspended_at: installation.suspended ? new Date().toISOString() : null }
      if (route === 'GET /app/installations') return json(res, 200, its ? [its] : [])
      if (parts[0] === 'repos') {
        const repository = `${parts[1]}/${parts[2]}`
        return its && ownerOf(repository) === app.owner && has(repository) ? json(res, 200, its) : json(res, 404, { message: 'Not Found' })
      }
      if (parts[1] === 'installations' && parts[3] === 'access_tokens' && req.method === 'POST') {
        if (state.listing && !body?.repositories) return json(res, state.listing, { message: 'Not Found' })
        if (state.hold) await state.hold
        if (!installation || String(installation.id) !== parts[2]) return json(res, 404, { message: 'Not Found' })
        const wanted = (body?.repositories as string[] | undefined)?.map((name) => `${app.owner}/${name}`)
        if (wanted?.some((name) => !on(name))) return json(res, 422, { message: 'There is at least one repository that does not exist or is not accessible to the parent installation.' })
        const permissions = body?.permissions ?? app.manifest.default_permissions
        if (Object.entries(permissions).some(([name, level]) => app.manifest.default_permissions[name] !== level && app.manifest.default_permissions[name] !== 'write')) return json(res, 422, { message: 'The permissions requested are not granted to this installation.' })
        const all = installation.all ? repositories.filter((r) => ownerOf(r) === app.owner) : installation.repositories
        // The newer format: long, with dots, to be taken as it is.
        const token: FakeToken = { app: app.id, token: `ghs_${app.id}_${randomBytes(120).toString('base64url')}.${randomBytes(120).toString('base64url')}.${randomBytes(60).toString('base64url')}`, repositories: state.widen ? all : wanted ?? all, permissions, expiresAt: Date.now() + state.life }
        tokens.set(token.token, token)
        return json(res, 201, { token: token.token, expires_at: new Date(token.expiresAt).toISOString(), permissions, repository_selection: wanted ? 'selected' : 'all', ...(wanted ? { repositories: token.repositories.map((full_name) => ({ full_name })) } : {}) })
      }
      return json(res, 404, { message: 'Not Found' })
    }
    const token = bearer(req)
    if (route === 'DELETE /installation/token') {
      if (state.revokeFails) return json(res, 502, { message: 'Bad gateway' })
      const its = good(token)
      if (!its) return json(res, 401, { message: 'Bad credentials' })
      its.revoked = true
      res.writeHead(204)
      return res.end()
    }
    if (!good(token)) return json(res, 401, { message: 'Bad credentials' })
    if (route === 'GET /installation/repositories') return json(res, 200, { total_count: good(token)!.repositories.length, repositories: good(token)!.repositories.map((full_name) => ({ full_name })) })
    // What gh asks for.
    const by = `${apps.find((a) => a.id === good(token)!.app)!.slug}[bot]`
    const pullJson = (p: FakePull) => ({ number: p.number, title: p.title, body: p.body, state: 'open', html_url: `https://github.com/${p.repository}/pull/${p.number}`, user: { login: p.by }, head: { ref: p.head }, base: { ref: p.base } })
    if (parts[0] === 'repos') {
      const repository = `${parts[1]}/${parts[2]}`
      if (!good(token, repository)) return json(res, 404, { message: 'Not Found' })
      if (parts.length === 3) return json(res, 200, { full_name: repository, default_branch: 'main', private: true, permissions: { push: true } })
      if (parts[3] === 'pulls' && req.method === 'POST') {
        if (!good(token, repository, 'pull_requests', 'write')) return json(res, 403, { message: 'Resource not accessible by integration' })
        const pull: FakePull = { number: pulls.length + 1, repository, title: body.title, body: body.body ?? '', head: body.head, base: body.base, by, comments: [] }
        pulls.push(pull)
        return json(res, 201, pullJson(pull))
      }
      if (parts[3] === 'pulls') return json(res, 200, pulls.filter((p) => p.repository === repository).map(pullJson))
      if (parts[3] === 'issues' && parts[5] === 'comments' && req.method === 'POST') { pulls[Number(parts[4]) - 1]!.comments.push(body.body); return json(res, 201, { body: body.body }) }
      if (parts[3] === 'commits' && parts[5] === 'check-runs') return json(res, 200, { total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] })
    }
    if (route === 'POST /graphql') return json(res, 200, graphql(body, token!, by))
    return json(res, 404, { message: 'Not Found' })
  }

  /** As far as `gh pr create` and `gh repo view` go. */
  function graphql({ query, variables: given }: { query: string; variables?: any }, token: string, by: string) {
    const variables = given ?? {}
    const repository = variables.owner ? `${variables.owner}/${variables.name ?? variables.repo}` : good(token)!.repositories[0]!
    const [owner, name] = repository.split('/') as [string, string]
    if (query.includes('createPullRequest')) {
      const i = variables.input
      const pull: FakePull = { number: pulls.length + 1, repository: good(token)!.repositories[0]!, title: i.title, body: i.body ?? '', head: i.headRefName, base: i.baseRefName, by, comments: [] }
      pulls.push(pull)
      return { data: { createPullRequest: { pullRequest: { id: `PR_${pull.number}`, url: `https://github.com/${pull.repository}/pull/${pull.number}` } } } }
    }
    if (!good(token, repository)) return { data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message: `Could not resolve to a Repository with the name '${repository}'.` }] }
    const repo = { id: 'R_1', name, owner: { id: 'U_1', login: owner }, nameWithOwner: repository, hasIssuesEnabled: true, viewerPermission: 'WRITE', defaultBranchRef: { name: 'main' }, isPrivate: true, parent: null, mergeCommitAllowed: true, rebaseMergeAllowed: true, squashMergeAllowed: true, isFork: false, pullRequests: { nodes: [], totalCount: 0 }, issueTemplates: [], pullRequestTemplates: [], issues: { nodes: [] } }
    const all: Record<string, unknown> = { repo_000: repo, repository: repo, viewer: { login: by }, PullRequest: { fields: [] }, StatusCheckRollupContextConnection: { fields: [] }, WorkflowRun: { fields: [] } }
    // Only what's asked for: gh takes no more.
    const data = Object.fromEntries(Object.entries(all).filter(([key]) => new RegExp(`(^|[\\s{])${key}\\s*[:({]`).test(query) && !(key === 'repository' && query.includes('repo_000'))))
    return { data }
  }

  /** github.com's git over HTTPS, for one that signs in as `x-access-token` with a token for that repository. */
  async function gitHttp(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'https://github.com')
    const [owner, name] = url.pathname.split('/').filter(Boolean) as [string, string]
    const repository = `${owner}/${(name ?? '').replace(/\.git$/, '')}`
    const [user, password] = Buffer.from((req.headers.authorization ?? '').replace(/^basic /i, ''), 'base64').toString().split(/:(.*)/s)
    const write = url.pathname.endsWith('git-receive-pack') || url.searchParams.get('service') === 'git-receive-pack'
    seen.push({ method: req.method ?? 'GET', path: `git ${url.pathname}` })
    if (!req.headers.authorization) { res.writeHead(401, { 'www-authenticate': 'Basic realm="GitHub"' }); return res.end() }
    if (user !== 'x-access-token' || !good(password, repository, 'contents', write ? 'write' : 'read')) { res.writeHead(password && good(password) ? 403 : 401, { 'www-authenticate': 'Basic realm="GitHub"' }); return res.end('no') }
    const cgi = spawn('git', ['http-backend'], { env: {
      PATH: process.env.PATH, GIT_PROJECT_ROOT: join(root, 'git'), GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: `/${repository}.git/${url.pathname.split('/').slice(3).join('/')}`, QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers['content-type'] ?? '', REMOTE_USER: 'x', REMOTE_ADDR: '127.0.0.1',
      ...(req.headers['content-encoding'] ? { HTTP_CONTENT_ENCODING: req.headers['content-encoding'] } : {}), ...(req.headers['git-protocol'] ? { GIT_PROTOCOL: req.headers['git-protocol'] as string } : {}),
    } as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'ignore'] })
    req.pipe(cgi.stdin)
    const out: Buffer[] = []
    cgi.stdout.on('data', (d) => out.push(d))
    cgi.on('close', () => {
      const all = Buffer.concat(out)
      const end = all.indexOf('\r\n\r\n')
      const headers = Object.fromEntries(all.subarray(0, end).toString().split('\r\n').map((line) => line.split(/: (.*)/s).slice(0, 2) as [string, string]))
      const status = Number(headers.Status?.split(' ')[0] ?? 200)
      delete headers.Status
      res.writeHead(status, headers)
      res.end(all.subarray(end + 4))
    })
  }

  const listen = (server: { listen(port: number, host: string, done: () => void): unknown; address(): unknown }) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))
  const api = createServer((req, res) => { handle(req, res).catch((error) => json(res, 500, { message: String(error) })) })
  const base = `http://127.0.0.1:${await listen(api)}`
  const closers: (() => void)[] = [() => { api.closeAllConnections(); api.close() }]

  return {
    base, hosts: { api: base, web: base }, root, seen, tokens, pulls, state, apps,
    /** Those that still work. */
    good: () => [...tokens.values()].filter((t) => good(t.token)),
    /** The tokens for a repository's work, not those that list where the App is. */
    given: () => [...tokens.values()].filter((t) => t.permissions.contents),
    dir: (repository: string) => join(root, 'git', `${repository}.git`),
    /** On these, each its owner's; an owner's not named here is left as it was. */
    install(repositories: string[], options: { all?: boolean } = {}) {
      for (const owner of new Set(repositories.map(ownerOf))) installations.set(owner, { id: 70 + owner.length, repositories: repositories.filter((r) => ownerOf(r) === owner), ...options })
    },
    uninstall(owner = login) { installations.delete(owner) },
    suspend(suspended = true, owner = login) { const its = installations.get(owner); if (its) its.suspended = suspended },
    deleteApp() { for (const app of apps) app.deleted = true },
    /** The user, in the browser, from the page this computer opened: GitHub's form confirmed, and back. `alter` changes where they're sent back to. */
    async confirm(page: string, alter: (back: string) => string = (back) => back, read: (text: string) => void = () => {}) {
      // The page is there once: what a test does again is GitHub's part, and the way back.
      const text = pages.get(page) ?? await (await fetch(page)).text()
      pages.set(page, text)
      read(text)
      const unescape = (s: string) => s.replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)))
      const action = unescape(/action="([^"]+)"/.exec(text)![1]!), manifest = unescape(/name="manifest" value="([^"]+)"/.exec(text)![1]!)
      const asked = await fetch(action, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ manifest }) })
      if (!asked.headers.get('location')) throw new Error(`GitHub said ${asked.status}`)
      const back = alter(asked.headers.get('location')!)
      const response = await fetch(back, { redirect: 'manual' })
      return { action, manifest: JSON.parse(manifest), back, response, text: await response.text() }
    },
    /** github.com for a real git: what its proxy is, and the certificate to trust. */
    async https() {
      const [key, cert] = [join(root, 'key.pem'), join(root, 'cert.pem')]
      await sh('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=github.com', '-addext', 'subjectAltName=DNS:github.com', '-keyout', key, '-out', cert])
      const tls = createTls({ key: await readFile(key), cert: await readFile(cert) }, (req, res) => { gitHttp(req, res).catch(() => res.destroy()) })
      const port = await listen(tls)
      const proxy = createServer()
      proxy.on('connect', (req, socket, head) => {
        if (req.url !== 'github.com:443') return void socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
        const to = connect(port, '127.0.0.1', () => { socket.write('HTTP/1.1 200 OK\r\n\r\n'); to.write(head); to.pipe(socket); socket.pipe(to) })
        to.on('error', () => socket.destroy()); socket.on('error', () => to.destroy())
      })
      const at = await listen(proxy)
      closers.push(() => { tls.closeAllConnections(); tls.close(); proxy.closeAllConnections(); proxy.close() })
      return { proxy: `http://127.0.0.1:${at}`, cert }
    },
    /** api.github.com for a real gh: the socket its `http_unix_socket` names. */
    async socket() {
      const path = join(root, 'gh.sock')
      const server = createServer((req, res) => { handle(req, res).catch((error) => json(res, 500, { message: String(error) })) })
      await new Promise<void>((resolve) => server.listen(path, resolve))
      closers.push(() => { server.closeAllConnections(); server.close() })
      return path
    },
    async close() { for (const close of closers) close(); await rm(root, { recursive: true, force: true }) },
  }
}
