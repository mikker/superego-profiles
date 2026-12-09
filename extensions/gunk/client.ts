// Thin HTTP client for a Gunk server's control API (/api/*) plus recursive local file collection for `gunk_push`.
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'
import { RpcError } from 'superego'
import {
  normalizeBaseUrl, shareUrlsOf,
  type GunkFileEntry, type GunkHistoryEntry, type GunkIndexRow, type GunkItemMeta, type GunkItemSnapshot, type GunkOpenResult, type LinkAccess,
} from './shared.ts'

export class GunkApiError extends Error {
  override readonly name = 'GunkApiError'
  readonly status: number
  readonly code: string
  readonly details?: Record<string, unknown>
  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

export type FetchLike = typeof fetch

export type RequestOpts = {
  json?: unknown
  body?: string | Uint8Array | null
  headers?: Record<string, string>
  query?: Record<string, string | number | boolean | undefined>
  signal?: AbortSignal
}

export class GunkClient {
  readonly baseUrl: string
  private readonly token: string
  private readonly fetchImpl: FetchLike
  private readonly threadId?: string
  constructor(
    baseUrl: string,
    token: string,
    fetchImpl: FetchLike = fetch,
    threadId?: string,
  ) {
    this.baseUrl = normalizeBaseUrl(baseUrl)
    this.token = token
    this.fetchImpl = fetchImpl
    this.threadId = threadId
  }

  url(path: string, query?: RequestOpts['query']): string {
    const u = new URL(this.baseUrl + path)
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined) u.searchParams.set(k, String(v))
    }
    return u.toString()
  }

  async request(method: string, path: string, opts: RequestOpts = {}): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      'Gunk-Harness': 'superego',
      ...opts.headers,
    }
    if (this.threadId && /^[\x21-\x7e]{1,128}$/.test(this.threadId)) {
      headers['Gunk-Thread'] = this.threadId
    }
    let body: BodyInit | null = opts.body instanceof Uint8Array ? new Blob([opts.body as BlobPart]) : (opts.body ?? null)
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(opts.json)
    }
    let res: Response
    try {
      res = await this.fetchImpl(this.url(path, opts.query), {
        method,
        headers,
        body,
        redirect: 'manual',
        signal: opts.signal,
      })
    } catch (e) {
      throw new GunkApiError(0, 'network', `Cannot reach ${this.baseUrl}: ${(e as Error).message}`)
    }
    if (res.status >= 200 && res.status < 300) return res
    throw await toGunkError(res)
  }

  async json<T>(method: string, path: string, opts: RequestOpts = {}): Promise<T> {
    const res = await this.request(method, path, opts)
    return (await res.json()) as T
  }

  // ── High-level item operations ─────────────────────────────────────────────────────────────────────────────────────

  createItem(input: {
    title: string
    slug?: string
    tags?: string[]
    body?: string
    data?: unknown
    linkAccess?: LinkAccess
    ttl?: string
    pinned?: boolean
  }, signal?: AbortSignal): Promise<{ item: GunkItemMeta; viewUrl: string | null; editUrl: string | null }> {
    return this.json('POST', '/api/items', { json: input, signal })
  }

  getItem(item: string, opts: { body?: boolean; data?: boolean; signal?: AbortSignal } = {}): Promise<GunkItemSnapshot> {
    return this.json('GET', itemPath(item), {
      query: { body: opts.body ? undefined : 0, data: opts.data ? undefined : 0 },
      signal: opts.signal,
    })
  }

  patchItem(item: string, patch: Record<string, unknown>, signal?: AbortSignal): Promise<{ item: GunkItemMeta }> {
    return this.json('PATCH', itemPath(item), { json: patch, signal })
  }

  shareItem(
    item: string,
    body: { linkAccess?: LinkAccess; rotate?: 'view' | 'edit' | 'both' },
    signal?: AbortSignal,
  ): Promise<{ item: GunkItemMeta; viewUrl: string | null; editUrl: string | null }> {
    return this.json('POST', itemPath(item, '/share'), { json: body, signal })
  }

  listItems(opts: { q?: string; tag?: string; limit?: number; signal?: AbortSignal } = {}): Promise<{ items: GunkIndexRow[]; cursor: string | null }> {
    return this.json('GET', '/api/items', {
      query: { q: opts.q, tag: opts.tag, limit: opts.limit },
      signal: opts.signal,
    })
  }

  getHistory(item: string, signal?: AbortSignal): Promise<GunkHistoryEntry[]> {
    return this.json('GET', itemPath(item, '/history'), { signal })
  }

  restoreHistory(item: string, historyId: number, signal?: AbortSignal): Promise<{ textRev: number; dataRev: number }> {
    return this.json('POST', itemPath(item, '/restore'), { json: { historyId }, signal })
  }

  mintCapability(item: string, opts: { role?: 'read' | 'write'; ttl?: string; signal?: AbortSignal } = {}): Promise<{ url: string; expiresAt: string; role: 'read' | 'write' }> {
    return this.json('POST', itemPath(item, '/open'), {
      json: { ...(opts.role ? { role: opts.role } : {}), ...(opts.ttl ? { ttl: opts.ttl } : {}) },
      signal: opts.signal,
    })
  }

  async openItem(
    item: string,
    opts: { role?: 'read' | 'write'; ttl?: string; includeContent?: boolean; signal?: AbortSignal } = {},
  ): Promise<GunkOpenResult> {
    const [snap, cap] = await Promise.all([
      this.getItem(item, { body: opts.includeContent, data: opts.includeContent, signal: opts.signal }),
      this.mintCapability(item, opts),
    ])
    const urls = shareUrlsOf(this.baseUrl, snap.item)
    return {
      item: snap.item,
      ownerUrl: cap.url,
      expiresAt: cap.expiresAt,
      role: cap.role,
      ...urls,
      ...(opts.includeContent ? { body: snap.body, data: snap.data } : {}),
      files: snap.files,
    }
  }

  replaceText(item: string, oldText: string, newText: string, signal?: AbortSignal): Promise<{ textRev: number }> {
    return this.json('POST', itemPath(item, '/text/patch'), { json: { oldText, newText }, signal })
  }

  async getData(item: string, pointer = '', signal?: AbortSignal): Promise<{ value: unknown; dataRev: number | null }> {
    const res = await this.request('GET', itemPath(item, `/data${pointerPath(pointer)}`), { signal })
    const value = await res.json()
    return { value, dataRev: revFromEtag(res.headers.get('etag')) }
  }

  patchData(
    item: string,
    op: 'set' | 'merge' | 'append' | 'del',
    pointer: string,
    value: unknown,
    ifRev?: number,
    signal?: AbortSignal,
  ): Promise<{ dataRev: number; index?: number }> {
    const method = op === 'set' ? 'PUT' : op === 'merge' ? 'PATCH' : op === 'append' ? 'POST' : 'DELETE'
    const body = op === 'del' ? undefined : op === 'append' ? { value } : value
    return this.json(method, itemPath(item, `/data${pointerPath(pointer)}`), {
      ...(body !== undefined ? { json: body } : {}),
      headers: ifRev !== undefined ? { 'If-Match': `"d${ifRev}"` } : {},
      signal,
    })
  }

  async uploadFile(item: string, relPath: string, bytes: Uint8Array, signal?: AbortSignal): Promise<GunkFileEntry> {
    return this.json('PUT', itemPath(item, `/files/${filePath(relPath)}`), {
      body: bytes,
      headers: {
        'Content-Type': contentTypeFor(relPath),
        'Content-Length': String(bytes.byteLength),
      },
      signal,
    })
  }

  async deleteFile(item: string, relPath: string, signal?: AbortSignal): Promise<void> {
    await this.request('DELETE', itemPath(item, `/files/${filePath(relPath)}`), { signal })
  }
}

export function itemPath(item: string, rest = ''): string {
  return `/api/items/${encodeURIComponent(item)}${rest}`
}

export function normalizePointer(raw: string | undefined): string {
  const t = (raw ?? '').trim()
  if (t === '' || t === '/') return ''
  return t.startsWith('/') ? t : `/${t}`
}

export function pointerPath(ptr: string): string {
  const p = normalizePointer(ptr)
  if (p === '') return ''
  return p.split('/').map((t) => encodeURIComponent(t)).join('/')
}

export function filePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

export function revFromEtag(etag: string | null): number | null {
  if (!etag) return null
  const m = /^"?[td](\d+)"?$/.exec(etag.trim())
  return m?.[1] ? Number(m[1]) : null
}

async function toGunkError(res: Response): Promise<GunkApiError> {
  const text = await res.text().catch(() => '')
  try {
    const parsed = JSON.parse(text) as { error?: { code?: string; message?: string; details?: Record<string, unknown> } }
    if (parsed?.error && typeof parsed.error.code === 'string' && typeof parsed.error.message === 'string') {
      return new GunkApiError(res.status, parsed.error.code, parsed.error.message, parsed.error.details)
    }
  } catch {
    // not JSON
  }
  const msg = text.trim().slice(0, 200) || res.statusText || `HTTP ${res.status}`
  return new GunkApiError(res.status, `http_${res.status}`, msg)
}

export function toRpcError(e: unknown): RpcError {
  if (e instanceof RpcError) return e
  if (e instanceof GunkApiError) return new RpcError(e.code, e.message)
  return new RpcError('internal', e instanceof Error ? e.message : String(e))
}

// ── Local file collection for gunk_push ──────────────────────────────────────────────────────────────────────────────

const SKIP_NAMES = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db'])

export type LocalFile = { abs: string; path: string; size: number }

export async function collectLocalFiles(targetPath: string): Promise<{ files: LocalFile[]; isDir: boolean; warnings: string[] }> {
  const absTarget = resolve(targetPath)
  const info = await stat(absTarget).catch(() => null)
  if (!info) throw new Error(`No such file or folder: ${targetPath}`)
  if (info.isFile()) {
    return { files: [{ abs: absTarget, path: basename(absTarget), size: info.size }], isDir: false, warnings: [] }
  }
  if (!info.isDirectory()) throw new Error(`Not a file or folder: ${targetPath}`)

  const rootReal = await realpath(absTarget)
  const files: LocalFile[] = []
  const warnings: string[] = []

  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (SKIP_NAMES.has(entry.name)) continue
      const full = join(dir, entry.name)
      const lst = await lstat(full)
      if (lst.isSymbolicLink()) {
        const resolved = await realpath(full).catch(() => null)
        if (!resolved || (resolved !== rootReal && !resolved.startsWith(rootReal + sep))) {
          warnings.push(`skipped symlink outside folder: ${relative(absTarget, full)}`)
          continue
        }
        const st = await stat(resolved)
        if (st.isDirectory()) await walk(full)
        else if (st.isFile()) files.push({ abs: resolved, path: toPosix(relative(absTarget, full)), size: st.size })
        continue
      }
      if (lst.isDirectory()) await walk(full)
      else if (lst.isFile()) files.push({ abs: full, path: toPosix(relative(absTarget, full)), size: lst.size })
    }
  }

  await walk(absTarget)
  return { files, isDir: true, warnings }
}

export async function readLocalFile(abs: string): Promise<Uint8Array> {
  const buf = await readFile(abs)
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

function toPosix(p: string): string {
  return p.split(sep).join('/')
}

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  mjs: 'application/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  wasm: 'application/wasm',
  pdf: 'application/pdf',
  csv: 'text/csv; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  woff2: 'font/woff2',
}

export function contentTypeFor(path: string): string {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return 'application/octet-stream'
  return MIME[path.slice(dot + 1).toLowerCase()] ?? 'application/octet-stream'
}
