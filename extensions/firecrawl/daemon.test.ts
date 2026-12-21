// firecrawl against a real daemon and a stand-in for Firecrawl's API (server.ts): what the agent is told before and
// after it loads the extension, the three tools' requests and answers, the key from Settings or the login shell, and
// failures said to the console and to the model, the key never said.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { callTool, callTools, say, testDaemon } from 'superego/testing'
import { firecrawlExtension, NO_KEY } from './daemon.ts'
import { fakeFirecrawl, type Handler } from './fake-firecrawl.ts'

const KEY = 'fc-secret-test-key'
const keyed = { loginEnv: async () => ({ env: { FIRECRAWL_API_KEY: KEY } }) }

/** The daemon's own environment is the last place a key is looked for: kept out, so a developer's doesn't count. */
let before: string | undefined
beforeEach(() => { before = process.env.FIRECRAWL_API_KEY; delete process.env.FIRECRAWL_API_KEY })
afterEach(() => { if (before !== undefined) process.env.FIRECRAWL_API_KEY = before; vi.restoreAllMocks() })

const WEB = [{ url: 'https://superego.dev', title: 'Superego', description: 'Make your own agent harness.' }]
const SEARCH = { success: true, data: { web: WEB, additionalResults: [{ type: 'vertical', data: { url: 'https://superego.dev', summary: 'Long' }, summary: 'Long' }] } }

const answer: Handler = ({ method, path }) => {
  if (path === '/v2/search') return { body: SEARCH }
  if (path === '/v2/scrape') return { body: { success: true, data: { markdown: '# Hello\n\nWorld', metadata: { title: 'Hello page', sourceURL: 'https://example.com' } } } }
  if (method === 'POST' && path === '/v2/crawl') return { body: { success: true, id: 'job-1', url: 'x' } }
  if (path === '/v2/crawl/job-1') return { body: { success: true, status: 'completed', completed: 2, total: 2, creditsUsed: 2, data: [
    { markdown: 'one', metadata: { sourceURL: 'https://example.com/a' } }, { markdown: 'two', metadata: { sourceURL: 'https://example.com/b' } },
  ] } }
  return { status: 404, body: { success: false, error: `no ${path}` } }
}

type Entry = { kind: string; model?: { role?: string; toolName?: string; details?: unknown; sections?: Record<string, string>; toolsAdded?: { name: string }[] }[] }
const entries = async (daemon: { transcript(id: string): Promise<string> }, id: string): Promise<Entry[]> => JSON.parse(await daemon.transcript(id))
const detailsOf = (all: Entry[], tool: string) => all.flatMap((e) => e.model ?? []).find((m) => m.role === 'toolResult' && m.toolName === tool)?.details

it('reaches the agent only once loaded, and searches with the key from the login shell', async () => {
  const api = await fakeFirecrawl(answer)
  const daemon = await testDaemon({
    extensions: [firecrawlExtension({ base: api.base })], onRequest: true, ...keyed,
    model: [callTool('load_extension', { name: 'firecrawl' }), callTool('firecrawl_search', { query: 'superego', limit: 1 }), say('Found it.')],
  })
  try {
    const thread = await daemon.thread('search the web for superego')
    const all = await entries(daemon, thread.id)
    const [first, ...changes] = all.filter((e) => e.kind === 'pi.system').map((e) => e.model?.[0])
    if (process.env.SHOW_PROMPT) console.log(JSON.stringify({ first: first?.sections?.extensions_to_load, changes }, null, 2))
    // Before: a line under extensions_to_load, no guidelines, no tools.
    expect(first?.sections?.extensions_to_load).toContain('- firecrawl: Web search, a page read as Markdown and a site crawled, through Firecrawl')
    expect(first?.sections?.firecrawl).toBeUndefined()
    expect(JSON.stringify(first)).toContain('"name":"load_extension"')
    expect(JSON.stringify(first)).not.toContain('firecrawl_search')
    // After: the guidelines and the three tools.
    const loaded = changes.find((s) => s?.sections?.firecrawl)
    expect(loaded?.sections?.firecrawl).toContain('each crawled page costs Firecrawl credits')
    expect(loaded?.toolsAdded?.map((t) => t.name)).toEqual(['firecrawl_search', 'firecrawl_scrape', 'firecrawl_crawl'])

    const calls = await daemon.toolCalls(thread)
    expect(calls[1]).toMatchObject({ name: 'firecrawl_search', result: { isError: false } })
    // Firecrawl's additionalResults (the pages again, as summaries) left out.
    expect(JSON.parse(calls[1]!.result!.text)).toEqual({ web: WEB })
    expect(api.seen).toEqual([{ method: 'POST', path: '/v2/search', auth: `Bearer ${KEY}`, body: { query: 'superego', limit: 1, sources: ['web'], timeout: 30_000 } }])
    expect(detailsOf(all, 'firecrawl_search')).toEqual({ query: 'superego', source: 'web', results: [{ url: 'https://superego.dev', title: 'Superego', description: 'Make your own agent harness.' }] })
  } finally {
    await daemon.close()
    await api.close()
  }
})

it('scrapes a page and crawls a site with the key from Settings → Models & Providers', async () => {
  const api = await fakeFirecrawl(answer)
  const daemon = await testDaemon({
    extensions: [firecrawlExtension({ base: api.base, pollMs: 1 })],
    model: [callTools(
      { name: 'firecrawl_scrape', args: { url: 'https://example.com', includeMetadata: true } },
      { name: 'firecrawl_crawl', args: { url: 'https://example.com', limit: 2, includePaths: ['^/docs'] } },
    ), say('Read them.')],
  })
  try {
    await writeFile(join(daemon.dataDir, 'auth.json'), JSON.stringify({ firecrawl: { type: 'api_key', key: KEY } }))
    const thread = await daemon.thread('read example.com')
    const [scrape, crawl] = await daemon.toolCalls(thread)
    expect(scrape!.result).toMatchObject({ isError: false })
    expect(scrape!.result!.text).toMatch(/^# Hello\n\nWorld\n\nMetadata:\n\{\n {2}"title": "Hello page"/)
    expect(crawl!.result).toMatchObject({ isError: false })
    expect(JSON.parse(crawl!.result!.text)).toMatchObject({ status: 'completed', data: [{ markdown: 'one' }, { markdown: 'two' }] })
    expect(api.seen.find((s) => s.path === '/v2/scrape')?.body).toEqual({ url: 'https://example.com', formats: ['markdown'], onlyMainContent: true, timeout: 30_000 })
    expect(api.seen.find((s) => s.path === '/v2/crawl')?.body).toEqual({ url: 'https://example.com', limit: 2, includePaths: ['^/docs'], scrapeOptions: { formats: ['markdown'], onlyMainContent: true } })
    expect(api.seen.every((s) => s.auth === `Bearer ${KEY}`)).toBe(true)
    const all = await entries(daemon, thread.id)
    expect(detailsOf(all, 'firecrawl_scrape')).toEqual({ url: 'https://example.com', title: 'Hello page', bytes: 14 })
    expect(detailsOf(all, 'firecrawl_crawl')).toEqual({ url: 'https://example.com', status: 'completed', pages: ['https://example.com/a', 'https://example.com/b'], creditsUsed: 2 })
  } finally {
    await daemon.close()
    await api.close()
  }
})

it('says where to add a key when there is none, and what Firecrawl said when it fails, to the console too and never the key', async () => {
  const errors = vi.spyOn(console, 'error')
  const api = await fakeFirecrawl(() => ({ status: 401, body: { success: false, error: 'Unauthorized: Invalid token' } }))
  const without = await testDaemon({ extensions: [firecrawlExtension({ base: api.base })], model: [callTool('firecrawl_search', { query: 'x' }), say('No key.')] })
  const rejected = await testDaemon({ extensions: [firecrawlExtension({ base: api.base })], ...keyed, model: [callTool('firecrawl_scrape', { url: 'https://example.com' }), say('Rejected.')] })
  try {
    const [none] = await without.toolCalls(await without.thread('search'))
    expect(none!.result).toMatchObject({ isError: true })
    expect(none!.result!.text).toContain(`Firecrawl search failed: ${NO_KEY}`)
    expect(NO_KEY).toContain('Settings → Models & Providers')
    expect(NO_KEY).toContain('FIRECRAWL_API_KEY')

    const [failed] = await rejected.toolCalls(await rejected.thread('scrape'))
    expect(failed!.result).toMatchObject({ isError: true })
    expect(failed!.result!.text).toContain('Firecrawl scrape failed: scrape: 401 Unauthorized: Unauthorized: Invalid token')

    const said = errors.mock.calls.map((args) => args.join(' '))
    expect(said).toContain(`firecrawl: search failed: ${NO_KEY}`)
    expect(said).toContain('firecrawl: scrape failed: scrape: 401 Unauthorized: Unauthorized: Invalid token')
    expect(said.join('\n')).not.toContain(KEY)
  } finally {
    await without.close()
    await rejected.close()
    await api.close()
  }
})
