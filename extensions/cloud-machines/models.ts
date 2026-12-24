// The models a thread on a new VM will have, before there's a VM to ask: as the last new one with the same environment
// and Superego reported them; else for Superego to work out from what the environment's variables are called (never what
// they hold).
import type { PlaceDescription, PlaceOutline } from 'superego'

type Catalog = NonNullable<PlaceDescription['models']>['catalog']

/** What a new machine reported when it was first linked to, before anyone signed in there by hand. */
export type Reported = { provider: string; environment: string | null; superego: string; keys: string[] | null; at: number; catalog: Catalog }

const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i])
/** How many reports are kept: one for each environment and Superego used lately. */
const KEPT = 12

/** `reports` with a new machine's, the one it takes the place of gone. */
export function withReport(reports: Reported[], next: Reported): Reported[] {
  const other = (r: Reported) => r.provider !== next.provider || r.environment !== next.environment || r.superego !== next.superego
  return [next, ...reports.filter(other)].slice(0, KEPT)
}

/** `keys`: the names of the environment's variables; null, they couldn't be read. */
export function modelsOf(reports: Reported[], want: { provider: string; environment: string | null; superego: string | null; keys: string[] | null }): PlaceOutline['models'] {
  const about = `Key from the ${want.environment} environment`
  const exact = reports.find((r) => r.provider === want.provider && r.environment === want.environment && r.superego === want.superego && (!r.keys || !want.keys || same(r.keys, want.keys)))
  // It was new, so whatever it had came with its environment.
  if (exact) return { catalog: exact.catalog, from: 'machine', ...(want.environment ? { about: Object.fromEntries(exact.catalog.models.map((m) => [m.group, about])) } : {}) }
  return want.keys?.length ? { env: want.keys, about } : undefined
}
