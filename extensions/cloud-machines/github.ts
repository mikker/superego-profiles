// GitHub access for the VMs, all of it decided here: the user's own Apps, one for each account their
// repositories are in, and their keys; which projects they switched on; and
// what a VM that asks is answered (`asked`, over the link it's reached by: MachineOwner.asked). A VM is known by the link
// it asks over, its projects by this computer's record of it, and each one's repository by the `origin` of the project's
// checkout here: what it says only picks among those. Its token is for that repository alone, lasts an hour at most, is
// kept in memory, and is revoked as the VM sleeps or goes, as the switch goes off, or GitHub is disconnected.
//
// No token, nor the key, is ever in a value, a log, an error, a file (the key is in Superego's secret store) or a command.
import { RpcError, type Json } from 'superego'
import { createGitHub, GitHubError, isAccount, jwtOf, ownerOf, repositoryOf, sameOwner, sameRepository, type App, type GitHubHosts, type Installation, type Token } from './github-app.ts'
import { connecting, whoCan, type Connecting } from './github-connect.ts'
import type { GitHubProject, GitHubView } from './shared.ts'

/** What a VM asks: its name, as `superego ask-home` there gives it. */
export const QUESTION = 'cloud-machines.github'

/** A token is made anew once it has less than this left: a push begun with one has time to end. */
const RENEW = 10 * 60_000
/** Once connected, how often it's looked whether the App is on a repository yet, and for how long. */
const LOOK_EVERY = 5_000, LOOK_FOR = 15 * 60_000

/** What's kept on disk: each account's App, but its key; and the projects switched on, by id. */
export type KeptGitHub = { apps: App[]; projects: string[] }
export const NO_GITHUB: KeptGitHub = { apps: [], projects: [] }

/** A VM as this computer has it: its record's id, and the projects it's for. */
export type Asking = { id: string; name: string; projects: { id?: string; name: string; source?: string }[] }

export type GitHubDeps = {
  hosts?: GitHubHosts
  file: { read(): Promise<KeptGitHub>; save(kept: KeptGitHub): Promise<void> }
  /** The key of an account's App, by its name in lowercase. */
  key: { get(owner: string): Promise<string | undefined>; set(owner: string, key: string | null): Promise<void> }
  project(id: string): Promise<{ id: string; name: string; paths: string[] } | undefined>
  /** The project a folder here is of. */
  projectOf(dir: string): Promise<string | undefined>
  /** The `origin` of a checkout here, as git reads it; '' for none. */
  origin(dir: string): Promise<string>
  publish(view: GitHubView): void
  /** What VMs have access to changed: each is told. */
  changed(): void
  timing?: { lookEvery?: number; connectFor?: number; retryRevoke?: number }
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const SETTINGS = 'Settings → Cloud machines, on your computer'

export type GitHubAccess = ReturnType<typeof createGitHubAccess>

export function createGitHubAccess(deps: GitHubDeps) {
  const github = createGitHub(deps.hosts)
  let kept: KeptGitHub = structuredClone(NO_GITHUB)
  let closed = false
  let open: (Connecting & { organization?: string }) | undefined
  let connectProblem: string | undefined
  /** Each App's, by its id: where it is on, as last asked, or what was wrong with asking; who it signs in as for now. */
  const installed = new Map<number, { all: boolean; names: string[]; more: boolean }>()
  const problems = new Map<number, string>()
  const signed = new Map<number, { jwt: string; until: number }>()
  const looking = new Map<number, ReturnType<typeof setTimeout>>()
  /** Whether an account is an organization, once GitHub said. */
  const kinds = new Map<string, boolean>()

  /**
   * The tokens there are, by VM and repository; and every one not yet over, revoked together. `at`, and
   * `epoch` for all of them: counted up as a VM is let go of, so one that was being made meanwhile is revoked as it comes.
   */
  const tokens = new Map<string, Token>()
  const making = new Map<string, Promise<Token>>()
  const live = new Map<string, Set<Token>>()
  const at = new Map<string, number>()
  let epoch = 0
  const stamp = (vm: string) => `${epoch}.${at.get(vm) ?? 0}`
  /** Those that couldn't be revoked, tried again until they're over by themselves. */
  const undead = new Set<Token>()
  let retry: ReturnType<typeof setTimeout> | undefined
  const underway = new Set<Promise<unknown>>()

  const load = deps.file.read().then((read) => { kept = { ...NO_GITHUB, ...read }; show() })
  load.catch(() => {}) // Said by whoever asks.
  const save = async () => { show(); await deps.file.save(kept) }

  /** The App of the account a repository is in: the only one that can be on it. */
  const appFor = (owner: string) => kept.apps.find((a) => sameOwner(a.owner, owner))
  const there = (app: App) => kept.apps.includes(app)

  function show() {
    if (closed) return
    const problem = connectProblem ?? (undead.size ? `A token couldn’t be revoked yet, and is tried again: it ends by itself at ${new Date(Math.max(...[...undead].map((t) => t.expiresAt))).toLocaleTimeString(undefined, { timeStyle: 'short' })}` : undefined)
    deps.publish({
      projects: [...kept.projects],
      apps: kept.apps.map((app) => {
        const on = installed.get(app.id), wrong = problems.get(app.id)
        return {
          owner: app.owner, ...(app.organization ? { organization: true as const } : {}), name: app.name, install: github.installUrl(app), settings: github.settingsUrl(app),
          ...(on ? { repositories: on.names, ...(on.more ? { more: true as const } : {}), ...(on.all ? { all: true as const } : {}) } : {}), ...(wrong ? { problem: wrong } : {}),
        }
      }),
      ...(open ? { connecting: { url: open.url, until: open.until, ...(open.organization ? { organization: open.organization, who: whoCan(open.organization) } : {}) } } : {}),
      ...(problem ? { problem } : {}),
    })
  }

  async function signedIn(app: App): Promise<string> {
    const has = signed.get(app.id)
    if (has && has.until > Date.now()) return has.jwt
    const again = `disconnect ${app.owner} and connect it again in ${SETTINGS}.`
    const key = await deps.key.get(app.owner.toLowerCase())
    if (!key) throw new RpcError('not_connected', `The key of ${app.owner}’s GitHub App is gone: ${again}`)
    let jwt: string
    // A key that isn't one is never quoted in what's wrong with it.
    try { jwt = jwtOf(app, key) } catch { throw new RpcError('not_connected', `The key of ${app.owner}’s GitHub App can’t be read: ${again}`) }
    if (there(app)) signed.set(app.id, { jwt, until: Date.now() + 5 * 60_000 })
    return jwt
  }

  // ── The Apps ──────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Begin connecting an account: the page of this computer's that leads to GitHub, to make an App in `organization`, or
   * the account of whoever is signed in there. Begun again, the one before is over.
   */
  async function connect(organization?: string): Promise<{ url: string }> {
    await load
    if (organization !== undefined) {
      if (!isAccount(organization)) throw new RpcError('invalid_params', 'That isn’t an organization’s name on GitHub')
      const its = await github.account(organization)
      if (!its) throw new RpcError('not_found', `There’s no ${organization} on GitHub.`)
      if (!its.organization) throw new RpcError('invalid_params', `${its.login} is a person’s account, not an organization.`)
      organization = its.login
      if (appFor(organization)) throw new RpcError('connected', `${organization} is connected already`)
    } else if (kept.apps.some((a) => !a.organization)) throw new RpcError('connected', 'Your own account is connected already')
    const where = organization ?? 'Your account'
    open?.close()
    connectProblem = undefined
    const mine: Connecting & { organization?: string } = Object.assign(await connecting(github, {
      ...(organization ? { organization } : {}), ...(deps.timing?.connectFor ? { last: deps.timing.connectFor } : {}),
      async made(app, key) {
        const undo = 'Delete it there'
        if (closed || open !== mine) throw new Error(`it was given up meanwhile, and the App ${app.name} made. ${undo}`)
        if (organization ? !app.organization || !sameOwner(app.owner, organization) : app.organization) throw new Error(`the App ${app.name} was made in ${app.owner}, not ${organization ?? 'your own account'}. ${undo}`)
        if (appFor(app.owner)) throw new Error(`${app.owner} is connected already. ${undo}: ${app.name}`)
        // The key first: an App without it is one to make again.
        try {
          await deps.key.set(app.owner.toLowerCase(), key)
          kept.apps = [...kept.apps, app].sort((a, b) => Number(Boolean(a.organization)) - Number(Boolean(b.organization)) || a.owner.localeCompare(b.owner))
          await save()
        } catch (error) {
          kept.apps = kept.apps.filter((a) => a !== app)
          await deps.key.set(app.owner.toLowerCase(), null).catch(() => {})
          throw new Error(`the App ${app.name} was made, but couldn’t be kept here (${message(error)}). ${undo}`)
        }
        look(app, Date.now() + LOOK_FOR)
      },
      over(error) {
        if (open !== mine) return
        open = undefined
        connectProblem = error && `${where} isn’t connected: ${error}`
        if (error) console.error(`cloud-machines: connecting GitHub: ${connectProblem}`)
        show()
      },
    }), organization ? { organization } : {})
    if (closed) { mine.close(); throw new Error('Cloud machines is stopping') }
    // Another begun while this one was: the last is the one.
    open?.close()
    open = mine
    show()
    return { url: mine.url }
  }

  /** Where each App is installed, asked now. What's wrong with one is said with it, and says nothing of another. */
  async function check(only?: App): Promise<void> {
    await load
    const known = () => JSON.stringify([...installed])
    const before = known()
    await Promise.all(kept.apps.filter((app) => !only || app === only).map(async (app) => {
      try {
        const jwt = await signedIn(app)
        const list: Installation[] = (await github.installations(jwt)).filter((i) => !i.suspended && sameOwner(i.owner, app.owner))
        const each = await Promise.all(list.map((i) => github.repositories(jwt, i.id)))
        if (!there(app)) return
        installed.set(app.id, { all: list.some((i) => i.all), names: each.flatMap((e) => e.names).sort((a, b) => a.localeCompare(b)), more: each.some((e) => e.more) })
        problems.delete(app.id)
      } catch (error) {
        if (!there(app)) return
        problems.set(app.id, error instanceof GitHubError && (error.status === 401 || error.status === 404)
          ? 'GitHub no longer knows the App: it was deleted there. Disconnect it here, and connect again.'
          : `Where the App is installed couldn’t be asked: ${message(error)}`)
        console.error(`cloud-machines: ${app.owner}: ${problems.get(app.id)}`)
      }
    }))
    show()
    if (known() !== before) deps.changed()
  }
  /** Looked at until it's on a repository: the user is choosing them on GitHub meanwhile. */
  function look(app: App, until: number) {
    clearTimeout(looking.get(app.id))
    if (closed || !there(app)) return
    void track(check(app)).then(() => {
      if (closed || !there(app) || installed.get(app.id)?.names.length || Date.now() > until) return
      const timer = setTimeout(() => look(app, until), deps.timing?.lookEvery ?? LOOK_EVERY)
      timer.unref?.()
      looking.set(app.id, timer)
    })
  }

  /**
   * An account's key and all that came of it gone from here, every token revoked first, and access off for the projects
   * whose repository is its own (and any whose can't be told). The App stays at GitHub, to be deleted there.
   */
  async function disconnect(owner: string): Promise<void> {
    await load
    const app = appFor(owner)
    if (!app) throw new RpcError('not_found', `GitHub isn’t connected for ${owner}`)
    clearTimeout(looking.get(app.id))
    await revokeAll()
    await deps.key.set(app.owner.toLowerCase(), null)
    for (const kind of [signed, installed, problems, looking]) kind.delete(app.id)
    connectProblem = undefined
    const off = new Set<string>()
    for (const id of kept.projects) {
      const repository = await repositoryHere(id)
      if (!repository || sameOwner(ownerOf(repository), app.owner)) off.add(id)
    }
    kept.apps = kept.apps.filter((a) => a !== app)
    kept.projects = kept.projects.filter((id) => !off.has(id))
    await save()
    // One asked for since.
    await revokeAll()
    deps.changed()
  }

  // ── The switch ────────────────────────────────────────────────────────────────────────────────────────────────

  /** The repository of a project's checkout here: `source`, the folder a VM's came from, where that's still the project's; else the first of its folders that has one. */
  async function repositoryHere(id: string, source?: string): Promise<string | undefined> {
    const project = await deps.project(id)
    if (!project) return undefined
    const folders = [...(source && await deps.projectOf(source).catch(() => undefined) === id ? [source] : []), ...project.paths]
    for (const dir of folders) {
      const origin = await deps.origin(dir).catch(() => '')
      if (origin) return repositoryOf(origin)
    }
    return undefined
  }

  /** What stands in the way of a project's access, in words for its settings; `fix`, where that's done. */
  async function lacking(repository: string | undefined): Promise<Pick<GitHubProject, 'missing' | 'fix'>> {
    if (!repository) return { missing: 'Its origin isn’t a repository on github.com.' }
    const owner = ownerOf(repository)
    const app = appFor(owner)
    if (!app) {
      const organization = await isOrganization(owner)
      // Someone's own account is connected by them alone, signed in as themselves; the user's is.
      if (!organization && kept.apps.some((a) => !a.organization)) return { missing: `It’s in ${owner}’s own account, which only they can connect.` }
      return { missing: `GitHub isn’t connected for ${owner}.`, fix: { label: `Connect ${owner}`, connect: { owner, ...(organization ? { organization: true as const } : {}) } } }
    }
    let on: { suspended: boolean } | null
    try { on = await github.installationOf(await signedIn(app), repository) } catch (error) { return { missing: `Whether the App is on ${repository} isn’t known: ${message(error)}.` } }
    if (on?.suspended) return { missing: `The App is suspended on ${repository}.`, fix: { label: 'Open GitHub', url: github.installUrl(app) } }
    return on ? {} : { missing: `The App isn’t on ${repository}.`, fix: { label: 'Add it on GitHub', url: github.installUrl(app) } }
  }
  /** Taken for one while GitHub can't say: the user says otherwise as they connect it. */
  async function isOrganization(owner: string): Promise<boolean> {
    const known = kinds.get(owner.toLowerCase())
    if (known !== undefined) return known
    try {
      const its = await github.account(owner)
      if (its) kinds.set(owner.toLowerCase(), its.organization)
      return its?.organization ?? true
    } catch (error) { console.error(`cloud-machines: whose account ${owner} is: ${message(error)}`); return true }
  }

  async function project(id: string): Promise<GitHubProject> {
    await load
    const repository = await repositoryHere(id)
    return { on: kept.projects.includes(id), ...(repository ? { repository } : {}), ...await lacking(repository) }
  }

  async function allow(id: string, on: boolean): Promise<void> {
    await load
    if (!await deps.project(id)) throw new RpcError('not_found', `No project ${id}`)
    if (on) {
      const { missing } = await project(id)
      if (missing) throw new RpcError('not_ready', missing)
      if (!kept.projects.includes(id)) kept.projects = [...kept.projects, id]
      await save()
    } else {
      kept.projects = kept.projects.filter((p) => p !== id)
      show()
      // Off from here, written down or not; what's out is taken back. A VM another project gives access asks for its own again.
      await Promise.all([deps.file.save(kept), revokeAll()])
    }
    deps.changed()
  }

  /** What a VM may have now, by this computer's record of it: each of its projects switched on, with its repository here. */
  async function granted(vm: Asking) {
    const found: { project: string; repository: string }[] = []
    for (const p of vm.projects) {
      if (!p.id || !kept.projects.includes(p.id)) continue
      const repository = await repositoryHere(p.id, p.source)
      if (repository) found.push({ project: p.name, repository })
    }
    return found
  }

  // ── What a VM asks ────────────────────────────────────────────────────────────────────────────────────────────

  async function asked(vm: Asking, params: Json | undefined, signal: AbortSignal): Promise<Json> {
    await load
    const given = (params && typeof params === 'object' && !Array.isArray(params) ? params as { repository?: unknown } : {}).repository
    if (given !== undefined && (typeof given !== 'string' || !/^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(given))) throw new RpcError('invalid_params', 'A repository is owner/name.')
    const mark = stamp(vm.id)
    const has = await granted(vm)
    const names = vm.projects.map((p) => p.name).join(', ')
    if (!has.length) {
      if (!vm.projects.some((p) => p.id)) throw new RpcError('off', 'GitHub access goes by project, and this VM has none.')
      throw new RpcError('off', kept.projects.some((id) => vm.projects.some((p) => p.id === id))
        ? `The origin of ${names} on your computer isn’t a repository on github.com.`
        : `GitHub access is off for ${names}: turn it on in its project settings, on your computer.`)
    }
    const its = given === undefined ? has : has.filter((h) => sameRepository(h.repository, given))
    if (!its.length) throw new RpcError('not_allowed', `This VM’s GitHub access is for ${has.map((h) => h.repository).join(' and ')} alone, not ${String(given)}.`)
    if (its.length > 1 && its.some((h) => !sameRepository(h.repository, its[0]!.repository))) throw new RpcError('which', `This VM has access to ${its.map((h) => h.repository).join(' and ')}: run it in one’s checkout, or name it (gh -R).`)
    const { repository } = its[0]!
    // Asked each time: taken off the repository there, or the App deleted, it's over at once.
    const app = appFor(ownerOf(repository))
    if (!app) throw new RpcError('not_connected', `GitHub isn’t connected for ${ownerOf(repository)}: connect it in ${SETTINGS}.`)
    const jwt = await signedIn(app)
    let on: { id: number; suspended: boolean } | null
    try { on = await github.installationOf(jwt, repository, signal) } catch (error) {
      if (error instanceof GitHubError && error.status === 401) throw new RpcError('not_connected', `GitHub no longer knows ${app.owner}’s App: connect it again in ${SETTINGS}.`)
      throw error
    }
    if (!on || on.suspended) {
      const key = keyOf(vm.id, repository)
      const token = tokens.get(key)
      if (token) { tokens.delete(key); await revoke(token, vm.id) }
      throw new RpcError('not_installed', on ? `The GitHub App is suspended on ${repository}: see ${SETTINGS}.` : `The GitHub App isn’t installed on ${repository}: add it in ${SETTINGS}.`)
    }
    const token = await tokenFor(vm.id, repository, on.id, jwt, mark)
    // Let go of while it was made, or switched off: it's revoked by then. The project's `origin` changed meanwhile: now.
    if (!(await granted(vm)).some((h) => sameRepository(h.repository, repository))) await letGo(vm.id)
    if (stamp(vm.id) !== mark || closed) throw takenBack()
    return { token: token.token, expires: Math.floor(token.expiresAt / 1000), repository: token.repository }
  }

  const keyOf = (vm: string, repository: string) => `${vm}\n${repository.toLowerCase()}`

  const takenBack = () => new RpcError('off', 'GitHub access was taken back just now.')

  async function tokenFor(vm: string, repository: string, installation: number, jwt: string, mark: string): Promise<Token> {
    if (stamp(vm) !== mark || closed) throw takenBack()
    const key = keyOf(vm, repository)
    const has = tokens.get(key)
    if (has && has.expiresAt - Date.now() > RENEW) return has
    // Not by the signal of who asked: another may wait for the same one, and what's made must be known here to be revoked.
    let made = making.get(key)
    if (!made) {
      made = track(github.mint(jwt, installation, repository).then(async (token) => {
        if (stamp(vm) !== mark || closed) { await revoke(token); throw takenBack() }
        tokens.set(key, token)
        const its = live.get(vm) ?? new Set()
        for (const old of its) if (old.expiresAt < Date.now()) its.delete(old)
        live.set(vm, its.add(token))
        return token
      }).finally(() => { if (making.get(key) === made) making.delete(key) }))
      making.set(key, made)
    }
    return made
  }

  function track<T>(work: Promise<T>): Promise<T> {
    underway.add(work)
    const done = () => { underway.delete(work) }
    work.then(done, done)
    return work
  }

  async function revoke(token: Token, vm?: string) {
    if (vm) live.get(vm)?.delete(token)
    if (token.expiresAt < Date.now()) return
    try { await github.revoke(token.token) } catch (error) {
      console.error(`cloud-machines: a GitHub token for ${token.repository} wasn't revoked yet: ${message(error)}`)
      undead.add(token)
      again()
      show()
    }
  }
  function again() {
    if (retry || closed) return
    retry = setTimeout(() => {
      retry = undefined
      void track((async () => {
        for (const token of [...undead]) {
          if (token.expiresAt >= Date.now()) { try { await github.revoke(token.token) } catch { continue } }
          undead.delete(token)
        }
        show()
        if (undead.size) again()
      })())
    }, deps.timing?.retryRevoke ?? 30_000)
    retry.unref?.()
  }

  /** A VM sleeps, or is gone: what it was given is over, and what's being made for it. */
  async function letGo(vm: string): Promise<void> {
    at.set(vm, (at.get(vm) ?? 0) + 1)
    for (const key of [...tokens.keys()]) if (key.startsWith(`${vm}\n`)) tokens.delete(key)
    // One being made for the VM as it was isn't one for it as it comes back.
    for (const key of [...making.keys()]) if (key.startsWith(`${vm}\n`)) making.delete(key)
    const its = [...live.get(vm) ?? []]
    live.delete(vm)
    await Promise.all(its.map((token) => revoke(token)))
  }
  const revokeAll = async () => { epoch++; making.clear(); await Promise.all([...live.keys()].map(letGo)); tokens.clear() }

  return {
    connect, disconnect, check, allow, project, asked, letGo, granted,
    cancel: () => { open?.close() },
    /** Whether a VM has access as far as is known without asking GitHub, and to what: what its agent is told. */
    async tells(vm: Asking): Promise<string[]> {
      await load
      return (await granted(vm)).map((h) => h.repository).filter((r) => {
        const app = appFor(ownerOf(r)), known = app && installed.get(app.id)
        return app && (!known || known.all || known.more || known.names.some((n) => sameRepository(n, r)))
      })
    },
    begin() { void load.then(() => { if (kept.apps.length && !closed) return track(check()) }).catch((error) => console.error(`cloud-machines: GitHub: ${message(error)}`)) },
    /** This extension goes: its address, and every token there is. */
    async close() {
      closed = true
      for (const timer of looking.values()) clearTimeout(timer)
      clearTimeout(retry)
      open?.close()
      await revokeAll()
      await Promise.allSettled([...undead].map((token) => github.revoke(token.token)))
      await Promise.allSettled([...underway])
    },
  }
}
