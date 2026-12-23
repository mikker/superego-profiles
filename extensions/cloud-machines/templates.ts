// Templates: a Box's disk saved after it was prepared, so the next one starts there. A base one (the basics and
// Superego, no machine's data) and, where the project opted in, one per project after its setup succeeded, keyed by the
// project, its .agents/setup's hash and the Superego commit. Only snapshots this extension made (their ids in its state)
// are ever deleted: never another's, however full the account's quota is.
import type { Provider } from './provider.ts'
import { sizeOrder } from './shared.ts'

export type Template = {
  snapshot: string
  /** Whose snapshot it is, by the provider's id. */
  provider: string
  kind: 'base' | 'project'
  project?: string
  setupHash?: string | null
  superego: string
  checkout?: string
  size: string
  createdAt: number
}

export type Want = { project?: string; superego: string; size: string }

const fits = (t: Template, size: string) => sizeOrder.indexOf(t.size) <= sizeOrder.indexOf(size)

/**
 * The best template for a new Box: this project's at this Superego, the base at this Superego, this project's at
 * another, the base at another; newest first within each. One larger than the Box can't be used (a disk only grows).
 */
export function pick(templates: Template[], want: Want): Template | undefined {
  const usable = templates.filter((t) => fits(t, want.size)).sort((a, b) => b.createdAt - a.createdAt)
  const mine = (t: Template) => t.kind === 'project' && want.project !== undefined && t.project === want.project
  return usable.find((t) => mine(t) && t.superego === want.superego)
    ?? usable.find((t) => t.kind === 'base' && t.superego === want.superego)
    ?? usable.find(mine)
    ?? usable.find((t) => t.kind === 'base')
}

/** The same family: the one a new template replaces (a project's own, or the base). */
export const sameFamily = (a: Pick<Template, 'kind' | 'project'>, b: Pick<Template, 'kind' | 'project'>) =>
  a.kind === b.kind && (a.kind === 'base' || a.project === b.project)

/**
 * Room for one more snapshot under the account's limit, made by deleting this extension's own, in this order: the same
 * family's (what the new one replaces), then base templates of another Superego commit. Never another's snapshot, and
 * never another project's template. Answers the templates left, and whether there's room now (and if not, why).
 */
export async function makeRoom(provider: Provider, templates: Template[], next: Pick<Template, 'kind' | 'project' | 'superego'>): Promise<{ templates: Template[]; room: true } | { templates: Template[]; room: false; why: string }> {
  const { snapshots: limit } = await provider.limits()
  if (limit === null) return { templates, room: true }
  let count = (await provider.snapshots()).length
  const ours = new Set(templates.map((t) => t.snapshot))
  const candidates = [
    ...templates.filter((t) => sameFamily(t, next)),
    ...templates.filter((t) => t.kind === 'base' && !sameFamily(t, next) && t.superego !== next.superego),
  ].filter((t) => ours.has(t.snapshot)).sort((a, b) => a.createdAt - b.createdAt)
  // Nothing goes unless what may go makes room: never a template deleted for nothing.
  const needed = count - limit + 1
  if (needed > candidates.length) {
    return { templates, room: false, why: `${limit} snapshots are saved already, ${candidates.length ? 'too few of them ones' : 'none of them one'} this would replace` }
  }
  let left = [...templates]
  for (const t of candidates.slice(0, Math.max(0, needed))) {
    await provider.snapshotRemove(t.snapshot)
    left = left.filter((x) => x.snapshot !== t.snapshot)
    count--
  }
  if (count < limit) return { templates: left, room: true }
  return { templates: left, room: false, why: `${limit} snapshots are saved already, none of them one this would replace` }
}
