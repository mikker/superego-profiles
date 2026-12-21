// Submissions under a bound data path: what counts as one, and which one an op touched. Pure, for both the daemon and
// its tests. A submission is an entry the app wrote under the path: a key of an object, or an array element with a
// string `id`. Its ID is the app's own and stable, so the binding and the ID together say whether it was seen.

export type Submission = { id: string; value: unknown }

const MAX_ID = 128

/** The submissions in the value at a bound path. Anything else there (a scalar, an array element without an id) isn't one. */
export function submissionsOf(value: unknown): Submission[] {
  if (Array.isArray(value)) {
    const out: Submission[] = []
    for (const entry of value) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const id = (entry as Record<string, unknown>).id
        if (typeof id === 'string' && id && id.length <= MAX_ID) out.push({ id, value: entry })
      }
    }
    return out
  }
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .filter(([id]) => id.length > 0 && id.length <= MAX_ID)
      .map(([id, v]) => ({ id, value: v }))
  }
  return []
}

/** One submission in the value at the bound path, or undefined: gone (withdrawn) or never there. */
export function submissionIn(value: unknown, id: string): Submission | undefined {
  return submissionsOf(value).find((s) => s.id === id)
}

const unescape = (token: string) => token.replace(/~1/g, '/').replace(/~0/g, '~')

/**
 * The submission IDs an op at `opPath` names under the bound `path`, as far as the op says (for attribution): the
 * next segment below the path, or the keys of an object merged or set at the path itself. An array push or a root
 * write names none: the re-read finds those.
 */
export function submissionIdsOfOp(path: string, opPath: string, op: string, value: unknown): string[] {
  const base = path === '/' ? '' : path
  const at = opPath === '/' ? '' : opPath
  if (at.startsWith(`${base}/`)) {
    const first = at.slice(base.length + 1).split('/')[0]
    return first ? [unescape(first)] : []
  }
  if (at === base && (op === 'merge' || op === 'set') && value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.keys(value)
  }
  return []
}

/** JSON-pointer escape of one token. */
export function escapeToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1')
}
