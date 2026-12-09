// Shared metadata, types, and URL helpers for the Gunk extension (both halves).

export const about = {
  name: 'gunk',
  version: '0.2.0',
  api: '^5.31',
  title: 'Gunk',
  description: 'Share artifacts, mini-apps, notes and live JSON stores on a self-hosted Gunk server.',
  panes: {
    gunk: 'a Gunk item rendered live beside the thread (App/Doc/Data/History tabs, share & watch controls), or an item browser when opened with no item. Params: { item?: "<id-or-slug>", title?, tab?: "app"|"doc"|"data"|"history" }.',
  },
}

export const PANE = 'gunk'
export const MENTION = 'gunk'
export const WATCHES_VALUE = 'gunk.watches'
export const DEFAULT_URL = 'https://gunk.work'

export const KEY = {
  url: 'gunk.url',
  token: 'gunk.token',
} as const

export type LinkAccess = 'none' | 'read' | 'write'

export type GunkFileEntry = {
  path: string
  contentType: string
  size: number
  etag: string
  updatedAt: string
}

export type GunkItemMeta = {
  id: string
  slug: string | null
  title: string
  tags: string[]
  linkAccess: LinkAccess
  viewToken: string | null
  editToken: string | null
  accessVersion: number
  pinned: boolean
  expiresAt: string | null
  textRev: number
  dataRev: number
  hasIndexHtml: boolean
  fileCount: number
  totalBytes: number
  createdAt: string
  updatedAt: string
}

export type GunkIndexRow = {
  id: string
  slug: string | null
  title: string
  excerpt?: string
  tags: string[]
  linkAccess: LinkAccess
  pinned: boolean
  expiresAt: string | null
  hasIndexHtml: boolean
  fileCount: number
  totalBytes: number
  createdAt: string
  updatedAt: string
}

export type GunkHistoryEntry = {
  id: number
  createdAt: string
  textRev: number
  dataRev: number
  actor: string
  preview: string
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

export type GunkItemSnapshot = {
  item: GunkItemMeta
  body?: string
  data?: JsonValue
  files: GunkFileEntry[]
}

export type GunkShareUrls = {
  viewUrl: string | null
  editUrl: string | null
  dashboardUrl: string
}

export type GunkOpenResult = {
  item: GunkItemMeta
  ownerUrl: string
  expiresAt: string
  role: 'read' | 'write'
  viewUrl: string | null
  editUrl: string | null
  dashboardUrl: string
  body?: string
  data?: JsonValue
  files: GunkFileEntry[]
}

export type WatchEntry = {
  item: string
  title: string
  pointer: string | null
  wake: boolean
  onText: boolean
  onData: boolean
  inline?: boolean
  quickPrompt?: string | null
  status: 'connecting' | 'connected' | 'reconnecting' | 'error'
  lastEventAt?: number
  lastError?: string
}

export type ThreadItemRef = {
  id: string
  slug: string | null
  title: string
  linkAccess: LinkAccess
  hasIndexHtml: boolean
  updatedAt: string
}

export type ThreadFacts = {
  items: ThreadItemRef[]
  watching?: string[]
  canvasItem?: string
}

/** Minimal shape of Superego's bundled `canvas.board` scoped value that we export to Gunk. */
export type CanvasShape =
  | { kind: 'note'; x: number; y: number }
  | { kind: 'ellipse'; x: number; y: number; w: number; h: number }
  | { kind: 'pen'; points: [number, number][] }

export type CanvasFrame = {
  id: string
  letter: string
  label: string
  url?: string
  viewport?: { width: number; height: number }
  kind?: 'page' | 'image'
  snapshot?: string
  error?: string
  pick?: 'chosen' | 'dropped'
}

export type CanvasRound = {
  id: string
  n: number
  kind: string
  at?: number
  ask?: string
  cards?: { id: string; text: string }[]
  frames?: CanvasFrame[]
}

export type CanvasMark = {
  id: string
  on: string
  shape: CanvasShape
  text?: string
  status?: string
}

export type CanvasBoard = {
  rounds?: CanvasRound[]
  marks?: CanvasMark[]
}

export type GuestCanvasMark = {
  id: string
  on: string
  shape: CanvasShape
  text?: string
  author?: string
  at?: string
}

export type CanvasSyncResult = {
  item: GunkItemMeta
  ownerUrl: string
  viewUrl: string | null
  editUrl: string | null
  dashboardUrl: string
  framesUploaded: number
  created: boolean
}

export type GunkConfigInfo = {
  url: string
  configured: boolean
}

export function normalizeBaseUrl(raw: string | undefined | null): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '')
  return trimmed || DEFAULT_URL
}

export function shareUrlsOf(baseUrl: string, item: Pick<GunkItemMeta, 'id' | 'viewToken' | 'editToken'>): GunkShareUrls {
  const base = normalizeBaseUrl(baseUrl)
  return {
    viewUrl: item.viewToken ? `${base}/s/${item.viewToken}/` : null,
    editUrl: item.editToken ? `${base}/s/${item.editToken}/` : null,
    dashboardUrl: `${base}/_/items/${encodeURIComponent(item.id)}`,
  }
}

/**
 * Extract an item id or slug from a Gunk URL (dashboard `/_/items/<id>`, link `/s/<id>.<secret>/...`) or return null.
 * Only matches URLs on `configuredBaseUrl` when provided.
 */
export function parseGunkUrl(raw: string, configuredBaseUrl?: string): { item: string; kind: 'dashboard' | 'share' } | null {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (configuredBaseUrl) {
    try {
      const base = new URL(normalizeBaseUrl(configuredBaseUrl))
      if (u.origin !== base.origin) return null
    } catch {
      return null
    }
  }
  const dash = /^\/_\/items\/([^/?#]+)/.exec(u.pathname)
  if (dash?.[1]) return { item: decodeURIComponent(dash[1]), kind: 'dashboard' }
  const share = /^\/s\/([^/?#.]+)\.[^/?#]+/.exec(u.pathname)
  if (share?.[1]) return { item: decodeURIComponent(share[1]), kind: 'share' }
  return null
}

/**
 * Does an incoming data op at `opPath` intersect a watched JSON pointer `watchPointer`?
 * Empty / null `watchPointer` matches everything.
 */
export function pointerMatches(watchPointer: string | null | undefined, opPath: string, op?: string, value?: unknown): boolean {
  if (!watchPointer || watchPointer === '' || watchPointer === '/') return true
  const w = watchPointer.startsWith('/') ? watchPointer : `/${watchPointer}`
  const o = opPath === '/' ? '' : opPath
  if (o === '') {
    // A root merge only touches keys present in the patch object.
    if (op === 'merge' && value && typeof value === 'object' && !Array.isArray(value)) {
      const topKey = w.slice(1).split('/')[0]!.replace(/~1/g, '/').replace(/~0/g, '~')
      return Object.prototype.hasOwnProperty.call(value, topKey)
    }
    return true // root set/replace affects every subtree
  }
  return o === w || o.startsWith(`${w}/`) || w.startsWith(`${o}/`)
}
