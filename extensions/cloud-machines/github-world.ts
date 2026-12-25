// The world GitHub access is tested in: test-world.ts's, with a stand-in for GitHub (fake-github.ts) and a project whose
// checkout is of acme/app.
import { afterEach, vi } from 'vitest'
import type { Json } from 'superego'
import { fakeGitHub, type FakeGitHub } from './fake-github.ts'
import { QUESTION } from './github.ts'
import { ACTIONS, GITHUB, METHODS, type GitHubProject, type GitHubView } from './shared.ts'
import { fakeJob, git, world } from './test-world.ts'

const fakes: FakeGitHub[] = []
afterEach(async () => { for (const fake of fakes.splice(0)) await fake.close(); vi.restoreAllMocks() })

export type Answer = { token: string; expires: number; repository: string }
/** A world with GitHub in it, its project `acme/app`'s. */
export async function start(options: Parameters<typeof world>[0] = {}, repositories?: string[]) {
  const hub = await fakeGitHub(repositories ? { repositories } : {})
  fakes.push(hub)
  const w = await world({ ...options, github: { hosts: hub.hosts, timing: { lookEvery: 30, retryRevoke: 50, connectFor: 5_000 } } })
  await git(w.app, 'remote', 'add', 'origin', 'git@github.com:acme/app.git')
  await w.daemon.until(() => Boolean(w.machines.state.owner), 'owned')
  const view = await w.daemon.watch<GitHubView>(GITHUB)
  /** An account's App as it's shown. */
  const appOf = (owner = 'acme') => view.value.apps.find((a) => a.owner === owner)
  const of = (project = w.project.id) => w.daemon.call<GitHubProject>(METHODS.githubProject, { id: project })
  /** A project's switch, for the repository it shows. */
  const allow = async (on: boolean, project = w.project.id, repository?: string) => w.daemon.dispatch(ACTIONS.githubAllow, { project, repository: repository ?? (await of(project)).repositories[0]?.repository ?? 'none/none', on })
  return {
    ...w, w, hub, view, appOf, allow,
    of,
    /** A project's one repository, as its settings have it. */
    only: async (project = w.project.id) => { const { repositories } = await of(project); if (repositories.length !== 1) throw new Error(`${repositories.length} repositories`); return repositories[0]! },
    async connect(organization?: string) {
      const { url } = await w.daemon.dispatch<{ url: string }>(ACTIONS.githubConnect, organization ? { organization } : {})
      return hub.confirm(url)
    },
    /** Connected, installed on `on`, and the project switched on. */
    async ready(on = ['acme/app']) {
      hub.install(on)
      await this.connect()
      await view.until((v) => Boolean(v.apps[0]?.repositories?.length), 'installed')
      await allow(true)
    },
    /** A VM of the project's, up: `ask` as it would over its link. */
    async vm(id: string, project = w.project.id) {
      const begin = await w.start(id, 'Fix the dates', { project })
      const { machine } = await w.engine().prepare('cubicle', begin, { size: 'small' }, fakeJob(begin.id).job)
      const record = w.engine().kept().machines.find((m) => m.link === machine)!
      return { machine, id: record.id, record, ask: (params?: Json, name = QUESTION, signal = AbortSignal.timeout(15_000)) => w.engine().owner.asked(machine, { name, ...(params !== undefined ? { params } : {}) }, { signal }) as Promise<Answer> }
    },
  }
}
