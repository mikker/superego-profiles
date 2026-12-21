// Shared metadata, types, and URL helpers for the Gunk extension (both halves).

export const about = {
  name: 'gunk',
  version: '0.3.0',
  api: '^5.74',
  title: 'Gunk',
  description: 'Share artifacts, mini-apps, notes and live JSON stores on a self-hosted Gunk server.',
  panes: {
    gunk: 'a Gunk item rendered live beside the thread (App/Doc/Data/History tabs, share & watch controls), or an item browser when opened with no item. Params: { ref?: "<g_ alias>", item?: "<id-or-slug>", title?, tab?: "app"|"doc"|"data"|"history" }.',
  },
}

export const PANE = 'gunk'
export const MENTION = 'gunk'
export const WATCHES_VALUE = 'gunk.watches'
/** The thread's references, bindings and reviews (its `state`, published per thread). */
export const REFS_VALUE = 'gunk.refs'
/** The project setting holding one optional pinned reference (`{ server, item }`: no URL, no title). */
export const PIN_SETTING = 'gunkPin'
/** A reference's short opaque alias, as mentions and pane params name it: `g_` and 8 base32 letters. */
export const ALIAS_RE = /^g_[a-z2-7]{8}$/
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
  /** Its alias on this machine's server (added by the daemon). */
  ref?: string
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

/**
 * A thread's reference to a Gunk item: which server (a key derived from its origin, never the URL) and which item
 * (its canonical ID), with a short opaque alias for mentions. No URL, token or capability is ever kept.
 */
export type GunkRef = {
  alias: string
  server: string
  item: string
  title: string
  app: boolean
  at: number
}

/** A watch the agent (or the pane) started, kept so it resumes after a restart on the daemon that started it. */
export type WatchSpec = {
  key: string
  /** The thread it runs for, as this daemon started it (a handoff moves the state, and it follows). */
  thread?: string
  alias: string
  server: string
  item: string
  machine: string
  pointer: string | null
  wake: boolean
  onData: boolean
  onText: boolean
  inline?: boolean
  quickPrompt?: string
  canvasSync?: boolean
  /** A digest of the watched value as last seen, so a restart or reconnect tells a real change from none. */
  seen?: string
}

/** The user's explicit binding of a data path in an item to this thread: new entries there come up for review. */
export type Binding = {
  id: string
  /** The thread it runs for, as this daemon started it (a handoff moves the state, and it follows). */
  thread?: string
  alias: string
  server: string
  item: string
  path: string
  machine: string
  state: 'active' | 'stopped'
  stopped?: string
  seenRev: number
  /** IDs of the entries at the path already seen (deduplication by binding and ID): those still there, uncapped. */
  seen: string[]
  createdAt: number
}

export type ReviewState = 'pending' | 'sending' | 'sent' | 'dismissed' | 'blocked' | 'uncertain'

/** A submission waiting for (or past) the user's review. Its content stays in Gunk; this is only its identity. */
export type Review = {
  binding: string
  submission: string
  actor: string
  at: number
  state: ReviewState
  why?: string
  /** The item's access version when it came in: a link revoked or rotated since then blocks sending it. */
  access?: number
}

export type GunkThreadState = {
  refs: GunkRef[]
  /** The shared Canvas board's reference (its alias; an item ID in earlier versions). */
  canvasItem?: string
  syncedGuestMarks?: string[]
  watches?: WatchSpec[]
  bindings?: Binding[]
  reviews?: Review[]
}

export const EMPTY_STATE: GunkThreadState = { refs: [] }

export type ThreadFacts = {
  items: { alias: string; title: string; app: boolean }[]
  watching?: number
  pending?: number
  canvasItem?: string
}

/** Why a reference can't be opened right now, or `ok`. */
export type RefStatus = 'ok' | 'missing-server' | 'offline' | 'denied' | 'gone'

export type RefView = { alias: string; title: string; app: boolean }

/** `gunk.open`: an authorized view of a reference, or why there's none. URLs here go to the pane only, never to state. */
export type GunkOpenView =
  | ({ state: 'ok'; ref: RefView } & GunkOpenResult)
  | { state: Exclude<RefStatus, 'ok'>; ref?: RefView; message: string }

export type PinView = {
  project: { id: string; name: string } | null
  pin: (RefView & { state: RefStatus; message?: string }) | null
}

export type MentionRow = { alias: string; title: string; detail: string; app: boolean; order: number }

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
  /** The configured server's key (`serverKeyOf`): references made against another server don't open here. */
  server: string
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
