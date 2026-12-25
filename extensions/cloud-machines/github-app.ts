// The user's own GitHub Apps, one an account, as GitHub's API has them (api.github.com, as documented for 2026): made from a manifest the
// user confirms in their browser, where it's installed, and installation tokens for one repository each. The App signs in
// with a JWT made here from its private key; a VM only ever gets a token.
//
// Nothing an answer holds is ever in an error: only GitHub's own `message`, and the status.
import { createPrivateKey, createSign } from 'node:crypto'

/**
 * The least that pushes a branch, opens and comments on a pull request, and reads its checks. Not workflows, nor
 * administration. `actions`: every workflow run of the repository's, its logs and artifacts too, which an agent mending CI reads.
 */
export const PERMISSIONS = { contents: 'write', pull_requests: 'write', metadata: 'read', checks: 'read', actions: 'read', statuses: 'read' } as const

/** What's kept of an App beside its key: nothing secret. `owner`: the account it's in, whose repositories alone it may be put on, as it's private. */
export type App = { id: number; clientId: string; slug: string; name: string; owner: string; organization?: true }
export type Installation = { id: number; owner: string; all: boolean; suspended: boolean }
export type Token = { token: string; expiresAt: number; repository: string }

export type GitHubHosts = { api: string; web: string }
export const GITHUB: GitHubHosts = { api: 'https://api.github.com', web: 'https://github.com' }

const VERSION = '2026-03-10'
const LIMIT = 6_000

/** A refusal or failure of GitHub's: `status` 0 when it couldn't be reached; `gone`, there's no such App any more. */
export class GitHubError extends Error {
  readonly status: number
  readonly gone: boolean
  constructor(message: string, status: number) { super(message); this.status = status; this.gone = status === 404 && /integration not found/i.test(message) }
}

/** `owner/name` of an address on github.com, as git has it; undefined for any other. */
export function repositoryOf(url: string): string | undefined {
  const m = /^(?:https?:\/\/(?:[^/@]*@)?(?:www\.)?github\.com(?::443)?\/|(?:ssh:\/\/)?[^/@:]+@github\.com[:/](?:22\/)?|ssh:\/\/[^/@]+@ssh\.github\.com:443\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim())
  return m && !/^\.+$/.test(m[2]!) ? `${m[1]}/${m[2]}` : undefined
}
export const sameRepository = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
export const ownerOf = (repository: string) => repository.split('/')[0]!
export const sameOwner = sameRepository
/** An account's name, as GitHub has them (a managed user's ends in _company). */
export const isAccount = (name: string) => /^[a-z\d](?:[\w-]{0,38})$/i.test(name)

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url')
/** Who the App is, signed with its key, for 9 minutes from now (10 is the most; a minute back, for clocks that differ). */
export function jwtOf(app: Pick<App, 'id' | 'clientId'>, key: string, now = Date.now()): string {
  const at = Math.floor(now / 1000)
  const text = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify({ iat: at - 60, exp: at + 540, iss: app.clientId || String(app.id) }))}`
  return `${text}.${base64url(createSign('RSA-SHA256').update(text).sign(createPrivateKey(key)))}`
}

export type GitHub = ReturnType<typeof createGitHub>

export function createGitHub(hosts: GitHubHosts = GITHUB) {
  async function ask(method: string, path: string, { auth, body, signal, ok = [] }: { auth?: string; body?: unknown; signal?: AbortSignal; ok?: number[] } = {}): Promise<{ status: number; body: any }> {
    let response: Response
    let text: string
    try {
      response = await fetch(`${hosts.api}${path}`, {
        method, signal: AbortSignal.any([AbortSignal.timeout(LIMIT), ...(signal ? [signal] : [])]),
        // Never followed: a repository that moved is said, and what signs in goes to no other address.
        redirect: 'manual',
        headers: {
          accept: 'application/vnd.github+json', 'x-github-api-version': VERSION, 'user-agent': 'superego-cloud-machines',
          ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      text = await response.text()
    } catch (error) {
      if (signal?.aborted) throw signal.reason
      throw new GitHubError(`GitHub couldn't be reached${error instanceof Error && error.name === 'TimeoutError' ? ` in ${LIMIT / 1000}s` : ''}`, 0)
    }
    let answer: any
    try { answer = text ? JSON.parse(text) : undefined } catch { answer = undefined }
    if (!response.ok && !ok.includes(response.status)) {
      const said = typeof answer?.message === 'string' ? `: ${answer.message.slice(0, 160)}` : ''
      throw new GitHubError(`GitHub answered ${response.status}${said}`, response.status)
    }
    return { status: response.status, body: answer }
  }
  const missing = (what: string) => new GitHubError(`GitHub's answer had no ${what}`, 200)

  return {
    hosts,
    /** Where the user puts the App on repositories, or takes it off; and where they delete it. */
    installUrl: (app: App) => `${hosts.web}/apps/${encodeURIComponent(app.slug)}/installations/new`,
    settingsUrl: (app: App) => `${hosts.web}/${app.organization ? `organizations/${encodeURIComponent(app.owner)}/` : ''}settings/apps/${encodeURIComponent(app.slug)}/advanced`,
    /** Where one is made: in the account of whoever is signed in there, or an organization's. */
    newUrl: (state: string, organization?: string) => `${hosts.web}/${organization ? `organizations/${encodeURIComponent(organization)}/` : ''}settings/apps/new?state=${encodeURIComponent(state)}`,

    /** Whose an account is, by its name, as it's written there; undefined: there's none. Public, so asked by nobody in particular. */
    async account(name: string): Promise<{ login: string; organization: boolean } | undefined> {
      const { status, body } = await ask('GET', `/users/${encodeURIComponent(name)}`, { ok: [404] })
      return status === 404 ? undefined : { login: String(body?.login ?? name), organization: body?.type === 'Organization' }
    },

    /** The App a manifest became, by the code GitHub sent the browser back with, and its private key. Once, within the hour. */
    async convert(code: string): Promise<{ app: App; key: string }> {
      const { body } = await ask('POST', `/app-manifests/${encodeURIComponent(code)}/conversions`)
      if (typeof body?.id !== 'number' || typeof body.slug !== 'string' || typeof body.pem !== 'string' || !isAccount(String(body.owner?.login ?? ''))) throw missing('App')
      return {
        app: {
          id: body.id, clientId: String(body.client_id ?? ''), slug: body.slug, name: String(body.name ?? body.slug), owner: String(body.owner.login),
          ...(body.owner.type === 'Organization' ? { organization: true as const } : {}),
        },
        key: body.pem,
      }
    },

    async installations(jwt: string): Promise<Installation[]> {
      const { body } = await ask('GET', '/app/installations?per_page=100', { auth: jwt })
      return (Array.isArray(body) ? body : []).map((i: any) => ({ id: i.id, owner: String(i.account?.login ?? ''), all: i.repository_selection === 'all', suspended: Boolean(i.suspended_at) }))
    },

    /** The installation that has a repository, asked now; null: the App isn't on it. */
    async installationOf(jwt: string, repository: string, signal?: AbortSignal): Promise<{ id: number; suspended: boolean } | null> {
      const { status, body } = await ask('GET', `/repos/${repository}/installation`, { auth: jwt, ok: [404, 301, 302, 307, 308], ...(signal ? { signal } : {}) })
      if (status === 404) {
        // Not that the App isn't on it: there's no App.
        const none = new GitHubError(`GitHub answered 404: ${String(body?.message ?? '')}`, 404)
        if (none.gone) throw none
        return null
      }
      if (status !== 200) throw new GitHubError(`${repository} has moved on GitHub: point the project's origin at where it is now`, status)
      if (typeof body?.id !== 'number') throw missing('installation')
      return { id: body.id, suspended: Boolean(body.suspended_at) }
    },

    /** The repositories an installation is on, by a token for reading their names alone, revoked after. `more`: there are others. */
    async repositories(jwt: string, installation: number): Promise<{ names: string[]; more: boolean }> {
      const { body } = await ask('POST', `/app/installations/${installation}/access_tokens`, { auth: jwt, body: { permissions: { metadata: 'read' } } })
      const token = body?.token
      if (typeof token !== 'string') throw missing('token')
      try {
        const listed = (await ask('GET', '/installation/repositories?per_page=100', { auth: token })).body
        const names = (listed?.repositories ?? []).map((r: any) => String(r.full_name))
        return { names, more: Number(listed?.total_count ?? 0) > names.length }
      } finally { await this.revoke(token).catch((error) => console.error(`cloud-machines: revoking a token for reading repositories' names: ${error instanceof Error ? error.message : error}`)) }
    },

    /** A token for `repository` alone, for an hour, with what `PERMISSIONS` has and no more: one that says otherwise is revoked. */
    async mint(jwt: string, installation: number, repository: string): Promise<Token> {
      const { body } = await ask('POST', `/app/installations/${installation}/access_tokens`, { auth: jwt, body: { repositories: [repository.split('/')[1]], permissions: PERMISSIONS } })
      if (typeof body?.token !== 'string') throw missing('token')
      const its = (body.repositories ?? []).map((r: any) => String(r.full_name))
      const more = Object.entries(body.permissions ?? {}).filter(([name, level]) => level !== 'read' && (PERMISSIONS as Record<string, string>)[name] !== level)
      if (its.length !== 1 || !sameRepository(its[0], repository) || more.length) {
        await this.revoke(body.token).catch(() => {})
        throw new GitHubError(`GitHub's token wasn't for ${repository} alone, so it isn't used`, 200)
      }
      const expiresAt = Date.parse(body.expires_at)
      return { token: body.token, expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 55 * 60_000, repository: its[0] }
    },

    /** One that's over already is as good as revoked. */
    async revoke(token: string): Promise<void> { await ask('DELETE', '/installation/token', { auth: token, ok: [401, 404] }) },
  }
}
