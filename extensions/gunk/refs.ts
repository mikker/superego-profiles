// Gunk references, daemon side: the server key and alias a reference is known by, what an error means for one, and
// what of an item may reach the agent and the transcript (never a URL, token or capability).
import { createHash } from 'node:crypto'
import { RpcError } from 'superego'
import { GunkApiError } from './client.ts'
import { normalizeBaseUrl, type GunkItemMeta, type RefStatus } from './shared.ts'

const B32 = 'abcdefghijklmnopqrstuvwxyz234567'

function base32(bytes: Uint8Array, chars: number): string {
  let out = ''
  let bits = 0
  let acc = 0
  for (const b of bytes) {
    acc = (acc << 8) | b
    bits += 8
    while (bits >= 5 && out.length < chars) {
      out += B32[(acc >>> (bits - 5)) & 31]
      bits -= 5
    }
    if (out.length >= chars) break
  }
  return out
}

const digest = (text: string) => new Uint8Array(createHash('sha256').update(text).digest())

/**
 * The key a server is known by in references: a digest of its origin, so references name a server without holding its
 * URL, and two servers' items never share a reference. A machine opens a reference only with the server it has
 * configured under the same key; a synced reference never makes it connect anywhere.
 */
export function serverKeyOf(url: string): string {
  const origin = new URL(normalizeBaseUrl(url)).origin.toLowerCase()
  return `s_${base32(digest(`gunk-server\n${origin}`), 10)}`
}

/** A reference's alias: short, opaque, the same for one item of one server on every thread and machine. */
export function aliasOf(server: string, item: string): string {
  return `g_${base32(digest(`gunk-ref\n${server}\n${item}`), 8)}`
}

/** What an item is, for the agent and the transcript: no share tokens, no URLs. */
export function publicMeta(item: GunkItemMeta) {
  return {
    id: item.id,
    slug: item.slug,
    title: item.title,
    tags: item.tags,
    linkAccess: item.linkAccess,
    hasIndexHtml: item.hasIndexHtml,
    fileCount: item.fileCount,
    textRev: item.textRev,
    dataRev: item.dataRev,
    pinned: item.pinned,
    expiresAt: item.expiresAt,
    updatedAt: item.updatedAt,
  }
}

export type RefProblem = { state: Exclude<RefStatus, 'ok'>; message: string }

/** What a failed Gunk call says about the reference: missing server, offline, denied or gone. */
export function problemOf(e: unknown): RefProblem {
  if (e instanceof RpcError) {
    if (e.kind === 'missing_server' || e.kind === 'not_configured') return { state: 'missing-server', message: e.message }
    if (e.kind === 'offline' || e.kind === 'denied' || e.kind === 'gone') return { state: e.kind, message: e.message }
    if (e.kind === 'not_found') return { state: 'gone', message: e.message }
    return { state: 'offline', message: e.message }
  }
  if (e instanceof GunkApiError) {
    if (e.status === 0 || e.status >= 500) return { state: 'offline', message: `Can't reach the Gunk server: ${e.message}` }
    if (e.status === 401 || e.status === 403) return { state: 'denied', message: `This machine's Gunk token can't open it: ${e.message}` }
    if (e.status === 404 || e.status === 410) {
      return { state: 'gone', message: 'Gone: deleted, expired, or not shared with this machine’s Gunk token.' }
    }
    return { state: 'offline', message: e.message }
  }
  return { state: 'offline', message: e instanceof Error ? e.message : String(e) }
}

/** The error a tool or action throws for a reference that can't be used now. */
export function problemError(p: RefProblem): RpcError {
  return new RpcError(p.state === 'missing-server' ? 'missing_server' : p.state, p.message)
}
