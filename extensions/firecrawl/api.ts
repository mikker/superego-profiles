// Firecrawl's v2 HTTP API, as the tools ask it: search, scrape, and a crawl started, polled until done and cancelled
// if it isn't (the remote job is ours until it ends, so a stop or a timeout never leaves one spending credits). Plain
// fetch, the key as a bearer token and never said back. And what the model gets of a long answer: its head, the whole
// saved to a temporary file.
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export const API = 'https://api.firecrawl.dev'

/** A search's answer: results grouped by where they're from. */
export type SearchData = { web?: Record<string, unknown>[]; news?: Record<string, unknown>[]; images?: Record<string, unknown>[] }
/** A scraped page: its markdown and what the page says of itself. */
export type Document = { markdown?: string; metadata?: Record<string, unknown> & { title?: string; sourceURL?: string; url?: string } }
/** A crawl as polled: how it stands, and its pages once done. */
export type CrawlStatus = { status: string; completed?: number; total?: number; creditsUsed?: number; expiresAt?: string; next?: string | null; data: Document[] }

/** What a call failed with: Firecrawl's own `error` where it said one, else its status and words. */
async function failure(what: string, response: Response): Promise<Error> {
  const text = await response.text().catch(() => '')
  let said = text.trim().slice(0, 500)
  try {
    const body = JSON.parse(text) as { error?: unknown; message?: unknown }
    if (typeof body.error === 'string') said = body.error
    else if (typeof body.message === 'string') said = body.message
  } catch { /* not JSON: its text as it is */ }
  return new Error(`${what}: ${response.status} ${response.statusText}${said ? `: ${said}` : ''}`)
}

export type Client = ReturnType<typeof firecrawlClient>

/** Firecrawl at `base` with `key`: each call its JSON's `data` (or the whole body where there's none). */
export function firecrawlClient(key: string, base = API) {
  const origin = new URL(base).origin
  async function request<T>(what: string, method: string, path: string, body: unknown, signal: AbortSignal): Promise<T> {
    // A crawl's later pages come as absolute URLs: followed only on Firecrawl's own host, so the key goes nowhere else.
    const url = new URL(path, base)
    if (url.origin !== origin) throw new Error(`${what}: refused to follow ${url.origin}, not ${origin}`)
    const response = await fetch(url, {
      method, signal,
      headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (!response.ok) throw await failure(what, response)
    const json = await response.json().catch(() => { throw new Error(`${what}: the answer wasn't JSON`) }) as { success?: boolean; error?: string } & T
    if (json.success === false) throw new Error(`${what}: ${json.error ?? 'Firecrawl said it failed'}`)
    return json
  }
  return {
    async search(params: Record<string, unknown>, signal: AbortSignal): Promise<SearchData> {
      return (await request<{ data?: SearchData }>('search', 'POST', '/v2/search', params, signal)).data ?? {}
    },
    async scrape(params: Record<string, unknown>, signal: AbortSignal): Promise<Document> {
      return (await request<{ data?: Document }>('scrape', 'POST', '/v2/scrape', params, signal)).data ?? {}
    },
    async startCrawl(params: Record<string, unknown>, signal: AbortSignal): Promise<{ id: string }> {
      const { id } = await request<{ id?: string }>('start crawl', 'POST', '/v2/crawl', params, signal)
      if (!id) throw new Error("start crawl: Firecrawl gave the crawl no id")
      return { id }
    },
    /** How a crawl stands; done, every page of it (its `next` followed). */
    async crawlStatus(id: string, signal: AbortSignal): Promise<CrawlStatus> {
      const first = await request<Partial<CrawlStatus>>('crawl status', 'GET', `/v2/crawl/${encodeURIComponent(id)}`, undefined, signal)
      const data = [...first.data ?? []]
      let next = first.status === 'completed' ? first.next : undefined
      while (next) {
        const page = await request<Partial<CrawlStatus>>('crawl status', 'GET', next, undefined, signal)
        data.push(...page.data ?? [])
        next = page.next
      }
      return { ...first, status: first.status ?? 'unknown', next: null, data }
    },
    async cancelCrawl(id: string, signal: AbortSignal): Promise<void> {
      await request('cancel crawl', 'DELETE', `/v2/crawl/${encodeURIComponent(id)}`, undefined, signal)
    },
  }
}

export type CrawlClient = Pick<Client, 'startCrawl' | 'crawlStatus' | 'cancelCrawl'>

/** `request`, rejected as soon as `signal` aborts (a fetch that ignores it, a client that never answers). */
export function abortable<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error('Request cancelled'))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    request.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** Cancel a crawl, best-effort: a failure is said to the console, and never hides why the crawl ended. */
async function cancel(client: CrawlClient, id: string) {
  const signal = AbortSignal.timeout(10_000)
  try {
    await abortable(client.cancelCrawl(id, signal), signal)
  } catch (error) {
    console.error(`firecrawl: cancelling crawl ${id}: ${(error as Error).message}`)
  }
}

export type CrawlOptions = { pollMs?: number; progress?: (status: CrawlStatus) => void }

/** A crawl to its end: started, polled every `pollMs`, cancelled unless it completed, a job started too late too. */
export async function crawlWebsite(client: CrawlClient, params: Record<string, unknown>, signal: AbortSignal, options: CrawlOptions = {}): Promise<CrawlStatus> {
  signal.throwIfAborted()
  const starting = client.startCrawl(params, signal)
  const job = await abortable(starting, signal).catch((error) => {
    void starting.then((late) => cancel(client, late.id), () => {})
    throw error
  })
  let complete = false
  try {
    while (true) {
      signal.throwIfAborted()
      const status = await abortable(client.crawlStatus(job.id, signal), signal)
      if (status.status === 'completed') {
        complete = true
        return status
      }
      if (status.status !== 'scraping') throw new Error(`Crawl ${job.id} ended with status ${status.status}`)
      options.progress?.(status)
      await sleep(options.pollMs ?? 2_000, undefined, { signal })
    }
  } finally {
    if (!complete) await cancel(client, job.id)
  }
}

/** Over either, the model gets the head of an output. */
export const MAX_BYTES = 50 * 1024
export const MAX_LINES = 2000

const size = (bytes: number) => bytes < 1024 ? `${bytes}B` : `${(bytes / 1024).toFixed(1)}KB`

/**
 * An output as the model gets it: whole within the limits; else its head (whole lines, a lone first line cut at the
 * byte limit), and the whole saved to a temporary file named by path (`saved`).
 */
export async function capOutput(output: string, name: string): Promise<{ text: string; saved?: string }> {
  const lines = output.split('\n')
  const total = Buffer.byteLength(output)
  if (total <= MAX_BYTES && lines.length <= MAX_LINES) return { text: output }
  const kept: string[] = []
  let bytes = 0
  for (const line of lines.slice(0, MAX_LINES)) {
    const more = Buffer.byteLength(line) + (kept.length ? 1 : 0)
    if (bytes + more > MAX_BYTES) break
    kept.push(line)
    bytes += more
  }
  if (!kept.length) kept.push(Buffer.from(lines[0]!).subarray(0, MAX_BYTES).toString('utf8').replace(/\uFFFD$/, ''))
  const head = kept.join('\n')
  const dir = await mkdtemp(join(tmpdir(), 'superego-firecrawl-'))
  const saved = join(dir, name)
  await writeFile(saved, output, 'utf8')
  const note = `[Output truncated: ${kept.length} of ${lines.length} lines (${size(Buffer.byteLength(head))} of ${size(total)}). Full output saved to: ${saved}]`
  return { text: `${head}\n\n${note}`, saved }
}
