// Firecrawl's client on its own: a crawl owned to its end (cancelled when stopped, when started too late, never started
// when stopped before), its later pages followed on Firecrawl's host alone, errors as Firecrawl said them, and long
// output cut with the whole saved.
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { capOutput, crawlWebsite, firecrawlClient, MAX_BYTES, MAX_LINES, type CrawlClient } from './api.ts'
import { fakeFirecrawl } from './fake-firecrawl.ts'

const never = <T,>() => new Promise<T>(() => {})

it('cancels the remote crawl when polling is interrupted', async () => {
  let polling!: () => void
  const started = new Promise<void>((resolve) => { polling = resolve })
  const cancelled: string[] = []
  const client: CrawlClient = {
    startCrawl: async () => ({ id: 'crawl-123' }),
    crawlStatus: () => { polling(); return never() },
    cancelCrawl: async (id) => { cancelled.push(id) },
  }
  const controller = new AbortController()
  const running = crawlWebsite(client, { url: 'https://example.com', limit: 1 }, controller.signal)
  await started
  controller.abort()
  await expect(running).rejects.toBeTruthy()
  expect(cancelled).toEqual(['crawl-123'])
})

it('cancels a job that finishes starting after the caller stopped', async () => {
  let finish!: (job: { id: string }) => void
  const cancelled: string[] = []
  const client: CrawlClient = {
    startCrawl: () => new Promise((resolve) => { finish = resolve }),
    crawlStatus: async () => { throw new Error('must not poll') },
    cancelCrawl: async (id) => { cancelled.push(id) },
  }
  const controller = new AbortController()
  const running = crawlWebsite(client, { url: 'https://example.com' }, controller.signal)
  controller.abort()
  await expect(running).rejects.toBeTruthy()
  finish({ id: 'late-job' })
  await new Promise((resolve) => setImmediate(resolve))
  expect(cancelled).toEqual(['late-job'])
})

it('never starts a crawl already stopped', async () => {
  const controller = new AbortController()
  controller.abort()
  const client: CrawlClient = {
    startCrawl: async () => { throw new Error('must not start') },
    crawlStatus: async () => { throw new Error('must not poll') },
    cancelCrawl: async () => { throw new Error('must not cancel') },
  }
  await expect(crawlWebsite(client, { url: 'https://example.com' }, controller.signal)).rejects.toBeTruthy()
})

it('polls until done, then follows later pages on its own host only', async () => {
  let polls = 0
  const api = await fakeFirecrawl(({ method, path }) => {
    if (method === 'POST' && path === '/v2/crawl') return { body: { success: true, id: 'c1' } }
    if (path === '/v2/crawl/c1') return { body: ++polls < 2 ? { success: true, status: 'scraping', completed: 0, total: 2, data: [] } : { success: true, status: 'completed', data: [{ markdown: 'a' }], next: `${api.base}/v2/crawl/c1?skip=1` } }
    if (path === '/v2/crawl/c1?skip=1') return { body: { success: true, status: 'completed', data: [{ markdown: 'b' }] } }
    return { status: 404, body: { success: false, error: 'no' } }
  })
  try {
    const done = await crawlWebsite(firecrawlClient('fc-key', api.base), { url: 'https://example.com' }, AbortSignal.timeout(5000), { pollMs: 1 })
    expect(done.data.map((d) => d.markdown)).toEqual(['a', 'b'])
    expect(api.seen.every((s) => s.auth === 'Bearer fc-key')).toBe(true)
    expect(api.seen.some((s) => s.method === 'DELETE')).toBe(false)

    const elsewhere = await fakeFirecrawl(() => ({ body: { success: true, status: 'completed', data: [], next: 'https://evil.example/steal' } }))
    try {
      await expect(firecrawlClient('fc-key', elsewhere.base).crawlStatus('c2', AbortSignal.timeout(5000))).rejects.toThrow(/refused to follow https:\/\/evil\.example/)
    } finally { await elsewhere.close() }
  } finally { await api.close() }
})

it('says what Firecrawl said when a call fails, and a crawl that failed', async () => {
  const api = await fakeFirecrawl(({ path }) => path === '/v2/search'
    ? { status: 402, body: { success: false, error: 'Insufficient credits' } }
    : path === '/v2/crawl' ? { body: { success: true, id: 'c3' } }
    : path === '/v2/crawl/c3' ? { body: { success: true, status: 'failed', data: [] } }
    : { body: { success: true } })
  try {
    const client = firecrawlClient('fc-key', api.base)
    await expect(client.search({ query: 'x' }, AbortSignal.timeout(5000))).rejects.toThrow('search: 402 Payment Required: Insufficient credits')
    await expect(crawlWebsite(client, { url: 'https://example.com' }, AbortSignal.timeout(5000))).rejects.toThrow('Crawl c3 ended with status failed')
    expect(api.seen.at(-1)).toMatchObject({ method: 'DELETE', path: '/v2/crawl/c3' })
  } finally { await api.close() }
})

it('keeps output within the limits whole, and cuts what is over them, saving the whole', async () => {
  expect(await capOutput('short\ntext', 'x.json')).toEqual({ text: 'short\ntext' })

  const lines = Array.from({ length: MAX_LINES + 500 }, (_, i) => `line ${i}`).join('\n')
  const cut = await capOutput(lines, 'crawl.json')
  expect(cut.text.split('\n').slice(0, MAX_LINES).at(-1)).toBe(`line ${MAX_LINES - 1}`)
  expect(cut.text).toContain(`[Output truncated: ${MAX_LINES} of ${MAX_LINES + 500} lines`)
  expect(cut.text).toContain(`Full output saved to: ${cut.saved}`)
  expect(await readFile(cut.saved!, 'utf8')).toBe(lines)

  const wide = 'x'.repeat(MAX_BYTES * 2)
  const one = await capOutput(wide, 'scrape.md')
  expect(Buffer.byteLength(one.text.split('\n\n[Output truncated')[0]!)).toBe(MAX_BYTES)
  expect(one.text).toContain('1 of 1 lines (50.0KB of 100.0KB)')
})
